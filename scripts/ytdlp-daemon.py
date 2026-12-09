#!/usr/bin/env python3
"""MONOLITH - Persistent warm yt-dlp JSON-lines worker daemon.

Imports yt_dlp once at process boot, caches up to 2 warm YoutubeDL instances (LRU),
resolves tracks via fast TVHTML5 /player + persistent in-memory Node JS solver (~150-250ms),
attaches a byte-identical WEB_CREATOR fastStartUrl for instant t+0s first-megabyte playback,
auto-caches preprocessed player JS on rotation, and falls back to ydl.extract_info.
"""
from __future__ import annotations

from collections import OrderedDict
import glob
import hashlib
import http.cookiejar
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse

# Isolate protocol stdout so any print() from yt_dlp or third-party plugins goes to stderr
PROTO_OUT = sys.stdout
sys.stdout = sys.stderr

try:
    import resource
except ImportError:  # Windows fallback
    resource = None

import yt_dlp  # noqa: E402
from yt_dlp.networking import Request  # noqa: E402

MAX_YDL_INSTANCES = 2
DEFAULT_CACHE_DIR = "/tmp/yt-dlp-cache"
TV_UA = "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version"
STREAM_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
TV_CLIENT_VERSION = "5.20260707"
WC_CLIENT_VERSION = "1.20250630.01.00"
ORIGIN = "https://www.youtube.com"
PREF_VALUE = "f4=4000000&f6=40000000&tz=UTC&hl=en"
VIDEO_ID_RE = re.compile(r"(?:v=|/v/|/embed/|/shorts/|youtu\.be/)([A-Za-z0-9_-]{11})")

_NODE_SOLVER_JS = r"""
const fs = require("fs");
const vm = require("vm");
const readline = require("readline");

let loadedPrepPath = "";
let solvedFns = null;

function makeBaseBox() {
  const box = {
    console, URL, URLSearchParams, TextEncoder, TextDecoder,
    Uint8Array, ArrayBuffer, DataView, Math, Date, JSON, RegExp,
    Error, TypeError, RangeError, Map, Set, Object, Array, String,
    Number, Boolean, Symbol, Promise, BigInt, Intl,
    parseInt, parseFloat, isNaN, isFinite,
    decodeURIComponent, encodeURIComponent, atob, btoa,
  };
  box.globalThis = box;
  box.self = box;
  box.window = box;
  return box;
}

function loadSolver(prepPath) {
  if (solvedFns && loadedPrepPath === prepPath) return solvedFns;
  const preprocessed = fs.readFileSync(prepPath, "utf8");
  const box = makeBaseBox();
  vm.createContext(box);
  solvedFns = vm.runInContext(`(function(_result){ ${preprocessed}; return _result; })`, box)({});
  loadedPrepPath = prepPath;
  return solvedFns;
}

function runPreprocess(rawPath, prepPath, libPath, corePath) {
  const rawJs = fs.readFileSync(rawPath, "utf8");
  const libCode = fs.readFileSync(libPath, "utf8");
  const coreCode = fs.readFileSync(corePath, "utf8");
  const box = makeBaseBox();
  box.global = box;
  box.structuredClone = (x) => JSON.parse(JSON.stringify(x));
  vm.createContext(box);
  vm.runInContext(
    libCode +
      '\nfunction require(name) { const r = (typeof lib !== "undefined" ? (lib?.lib ?? lib) : globalThis)[name]; if (!r) throw new Error("Missing: " + name); return r; }\n' +
      coreCode,
    box
  );
  const jsc = box.jsc?.default ?? box.jsc;
  const out = jsc({ type: "player", player: rawJs, output_preprocessed: true, requests: [] });
  if (!out || !out.preprocessed_player) {
    throw new Error("Empty preprocessed_player from jsc");
  }
  const tmpPath = `${prepPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, out.preprocessed_player, "utf8");
  fs.renameSync(tmpPath, prepPath);
  loadedPrepPath = "";
  solvedFns = null;
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  try {
    const req = JSON.parse(line);
    if (req.cmd === "preprocess") {
      runPreprocess(req.rawPath, req.prepPath, req.libPath, req.corePath);
      process.stdout.write(JSON.stringify({ ok: true }) + "\n");
      return;
    }
    const fns = loadSolver(req.prepPath);
    const sigOut = req.s && typeof fns.sig === "function" ? String(fns.sig(req.s) || "") : "";
    const nOut = req.n && typeof fns.n === "function" ? String(fns.n(req.n) || "") : "";
    process.stdout.write(JSON.stringify({ ok: true, sig: sigOut, n: nOut }) + "\n");
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }) + "\n");
  }
});
"""

_ydl_cache: "OrderedDict[tuple, yt_dlp.YoutubeDL]" = OrderedDict()
_tv_session_state: dict = {"cookie_file": "", "cookie_mtime_ns": 0, "player_id": "", "sts": 0, "warmed_at": 0.0}
_node_solver_proc: subprocess.Popen | None = None


class _QuietLogger:
    def debug(self, msg):
        pass

    def info(self, msg):
        pass

    def warning(self, msg):
        pass

    def error(self, msg):
        pass


_LOGGER = _QuietLogger()


def _get_rss_mb() -> float:
    try:
        with open("/proc/self/statm", "r", encoding="ascii") as fh:
            parts = fh.read().split()
        if len(parts) >= 2:
            pages = int(parts[1])
            page_size = os.sysconf("SC_PAGE_SIZE")
            return round((pages * page_size) / (1024.0 * 1024.0), 1)
    except Exception:
        pass
    if resource is not None:
        try:
            raw = float(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
            if sys.platform == "darwin":
                return round(raw / (1024.0 * 1024.0), 1)
            return round(raw / 1024.0, 1)
        except Exception:
            pass
    return 0.0


def _get_cookie_mtime_ns(cookie_file: str) -> int:
    if not cookie_file:
        return 0
    try:
        return os.stat(cookie_file).st_mtime_ns
    except OSError:
        return 0


def _close_node_solver() -> None:
    global _node_solver_proc
    proc = _node_solver_proc
    _node_solver_proc = None
    if proc is None:
        return
    try:
        if proc.stdin:
            proc.stdin.close()
    except Exception:
        pass
    try:
        proc.terminate()
        proc.wait(timeout=1.0)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _get_node_solver() -> subprocess.Popen:
    global _node_solver_proc
    if _node_solver_proc is not None and _node_solver_proc.poll() is None:
        return _node_solver_proc
    _close_node_solver()
    _node_solver_proc = subprocess.Popen(
        ["node", "-e", _NODE_SOLVER_JS],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=sys.stderr,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )
    return _node_solver_proc


def _call_node_solver(payload: dict) -> dict:
    proc = _get_node_solver()
    assert proc.stdin is not None and proc.stdout is not None
    try:
        proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
        proc.stdin.flush()
        raw_resp = proc.stdout.readline()
    except Exception:
        _close_node_solver()
        raise
    if not raw_resp:
        _close_node_solver()
        raise RuntimeError("Node solver closed stdout unexpectedly")
    resp = json.loads(raw_resp)
    if not resp.get("ok"):
        raise RuntimeError(str(resp.get("error") or "Node solver failed"))
    return resp


def _find_ejs_solver_files() -> tuple[str, str]:
    try:
        import yt_dlp_ejs  # type: ignore

        base = os.path.join(os.path.dirname(yt_dlp_ejs.__file__), "yt", "solver")
        lib_p = os.path.join(base, "lib.min.js")
        core_p = os.path.join(base, "core.min.js")
        if os.path.isfile(lib_p) and os.path.isfile(core_p):
            return lib_p, core_p
    except Exception:
        pass
    for lib_p in glob.glob("/opt/ytdlp/lib/python*/site-packages/yt_dlp_ejs/yt/solver/lib.min.js"):
        core_p = os.path.join(os.path.dirname(lib_p), "core.min.js")
        if os.path.isfile(core_p):
            return lib_p, core_p
    return "", ""


def _get_ydl(cookie_file: str, proxy_url: str, fmt: str, pot_base_url: str, cache_dir: str) -> yt_dlp.YoutubeDL:
    key = (cookie_file, proxy_url, fmt, pot_base_url, cache_dir, _get_cookie_mtime_ns(cookie_file))
    cached = _ydl_cache.get(key)
    if cached is not None:
        _ydl_cache.move_to_end(key)
        return cached

    while len(_ydl_cache) >= MAX_YDL_INSTANCES:
        _, old_ydl = _ydl_cache.popitem(last=False)
        try:
            old_ydl.close()
        except Exception:
            pass

    argv = ["--ignore-config"]
    if pot_base_url:
        argv.extend(["--extractor-args", f"youtubepot-bgutilhttp:base_url={pot_base_url}"])
    argv.extend(["--extractor-args", "youtube:player_client=tv_downgraded;player_skip=webpage"])
    if cookie_file:
        argv.extend(["--cookies", cookie_file])
    if proxy_url:
        argv.extend(["--proxy", proxy_url])
    argv.extend([
        "--js-runtimes", "node",
        "--cache-dir", cache_dir,
        "--force-ipv4",
        "--no-playlist",
        "--no-warnings",
        "-q",
        "-f", fmt,
    ])

    ydl_opts = yt_dlp.parse_options(argv).ydl_opts
    ydl_opts["logger"] = _LOGGER
    ydl_opts["quiet"] = True
    ydl_opts["no_warnings"] = True
    ydl_opts["no_color"] = True
    ydl_opts["noprogress"] = True

    ydl = yt_dlp.YoutubeDL(ydl_opts)
    _ydl_cache[key] = ydl
    return ydl


def _extract_video_id(url: str) -> str:
    m = VIDEO_ID_RE.search(url)
    if m:
        return m.group(1)
    candidate = url.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", candidate):
        return candidate
    return ""


def _make_auth_header(cookiejar) -> str:
    cmap = {}
    for c in cookiejar:
        if "youtube.com" in (c.domain or ""):
            cmap[c.name] = c.value
    ts = int(time.time())

    def _hash(scheme: str, val: str | None):
        if not val:
            return None
        digest = hashlib.sha1(f"{ts} {val} {ORIGIN}".encode("utf-8")).hexdigest()
        return f"{scheme} {ts}_{digest}"

    parts = [
        _hash("SAPISIDHASH", cmap.get("SAPISID") or cmap.get("__Secure-3PAPISID")),
        _hash("SAPISID1PHASH", cmap.get("__Secure-1PAPISID")),
        _hash("SAPISID3PHASH", cmap.get("__Secure-3PAPISID")),
    ]
    return " ".join(p for p in parts if p)


def _ensure_player_cache(ydl: yt_dlp.YoutubeDL, player_id: str, cache_dir: str) -> tuple[str, int]:
    os.makedirs(cache_dir, exist_ok=True)
    prep_path = os.path.join(cache_dir, f"tcl-prep-{player_id}.js")
    sts_path = os.path.join(cache_dir, f"tcl-sts-{player_id}.txt")

    if os.path.isfile(prep_path) and os.path.isfile(sts_path):
        try:
            sts_val = int(open(sts_path, "r", encoding="utf-8").read().strip())
            if sts_val > 0:
                return prep_path, sts_val
        except Exception:
            pass

    lib_path, core_path = _find_ejs_solver_files()
    if not lib_path or not core_path:
        return "", 0

    tcl_url = f"{ORIGIN}/s/player/{player_id}/player_ias_tcl.vflset/en_US/base.js"
    raw_js = ydl.urlopen(Request(tcl_url, headers={"User-Agent": TV_UA})).read().decode("utf-8", "ignore")
    m_sts = re.search(r"signatureTimestamp[:=]\s*(\d+)", raw_js)
    sts_val = int(m_sts.group(1)) if m_sts else 20789001

    raw_path = os.path.join(cache_dir, f"tcl-raw-{player_id}.js")
    try:
        with open(raw_path, "w", encoding="utf-8") as fh:
            fh.write(raw_js)
        _call_node_solver({
            "cmd": "preprocess",
            "rawPath": raw_path,
            "prepPath": prep_path,
            "libPath": lib_path,
            "corePath": core_path,
        })
        with open(sts_path, "w", encoding="utf-8") as fh:
            fh.write(str(sts_val))
    finally:
        try:
            if os.path.exists(raw_path):
                os.remove(raw_path)
        except OSError:
            pass

    return prep_path, sts_val


def _ensure_tv_session(ydl: yt_dlp.YoutubeDL, cookie_file: str, cache_dir: str) -> tuple[str, str, int]:
    now = time.time()
    mtime = _get_cookie_mtime_ns(cookie_file)
    same_session = (
        _tv_session_state["cookie_file"] == cookie_file
        and _tv_session_state["cookie_mtime_ns"] == mtime
        and _tv_session_state["player_id"]
        and _tv_session_state["sts"] > 0
        and (now - _tv_session_state["warmed_at"]) < 1800.0
    )
    if same_session:
        player_id = _tv_session_state["player_id"]
        prep_path = os.path.join(cache_dir, f"tcl-prep-{player_id}.js")
        if os.path.isfile(prep_path):
            return player_id, prep_path, _tv_session_state["sts"]

    ydl.cookiejar.set_cookie(http.cookiejar.Cookie(
        version=0, name="PREF", value=PREF_VALUE,
        port=None, port_specified=False, domain=".youtube.com",
        domain_specified=True, domain_initial_dot=True, path="/", path_specified=True,
        secure=False, expires=None, discard=True, comment=None, comment_url=None, rest={}, rfc2109=False,
    ))
    tv_html = ydl.urlopen(Request(
        f"{ORIGIN}/tv",
        headers={"User-Agent": TV_UA, "Accept-Language": "en-US,en;q=0.9"},
    )).read().decode("utf-8", "ignore")

    m = re.search(r"/s/player/([a-zA-Z0-9_-]+)/", tv_html)
    player_id = m.group(1) if m else (_tv_session_state["player_id"] or "4478f82b")
    prep_path, sts = _ensure_player_cache(ydl, player_id, cache_dir)
    if not prep_path or sts <= 0:
        return "", "", 0

    _tv_session_state.update({
        "cookie_file": cookie_file,
        "cookie_mtime_ns": mtime,
        "player_id": player_id,
        "sts": sts,
        "warmed_at": now,
    })
    return player_id, prep_path, sts


def _extract_clen(fmt: dict, url_str: str) -> str:
    raw = str(fmt.get("contentLength") or "").strip()
    if raw.isdigit():
        return raw
    m = re.search(r"[?&]clen=(\d+)", url_str)
    return m.group(1) if m else ""


def _solve_format_url(fmt: dict, prep_path: str) -> str | None:
    sc = fmt.get("signatureCipher") or fmt.get("cipher") or ""
    if sc:
        sp = urllib.parse.parse_qs(sc, keep_blank_values=True)
        base_url = (sp.get("url") or [""])[0]
        s_val = (sp.get("s") or [""])[0]
        sp_key = (sp.get("sp") or ["signature"])[0] or "signature"
    else:
        base_url = str(fmt.get("url") or "")
        s_val = ""
        sp_key = "signature"

    if not base_url.startswith("http"):
        return None

    parsed_base = urllib.parse.urlparse(base_url)
    base_qs = urllib.parse.parse_qs(parsed_base.query, keep_blank_values=True)
    n_val = (base_qs.get("n") or [""])[0]

    sig_out = ""
    n_out = ""
    if s_val or n_val:
        solved = _call_node_solver({"cmd": "solve", "prepPath": prep_path, "s": s_val, "n": n_val})
        sig_out = str(solved.get("sig") or "")
        n_out = str(solved.get("n") or "")
        if s_val and not sig_out:
            return None

    final_url = base_url
    if sig_out:
        sep = "&" if "?" in final_url else "?"
        final_url = f"{final_url}{sep}{sp_key}={urllib.parse.quote(sig_out, safe='')}"
    if n_val and n_out:
        final_url = re.sub(r"([?&]n=)[^&]+", lambda m: f"{m.group(1)}{urllib.parse.quote(n_out, safe='')}", final_url)
    return final_url


def _try_fast_web_creator_url(
    ydl: yt_dlp.YoutubeDL,
    video_id: str,
    prep_path: str,
    sts: int,
    target_itag: int,
    target_clen: str,
    auth: str,
) -> str | None:
    if not target_itag or not target_clen:
        return None
    wc_body = json.dumps({
        "context": {
            "client": {
                "clientName": "WEB_CREATOR",
                "clientVersion": WC_CLIENT_VERSION,
                "hl": "en",
                "timeZone": "UTC",
                "utcOffsetMinutes": 0,
            }
        },
        "videoId": video_id,
        "playbackContext": {
            "contentPlaybackContext": {
                "html5Preference": "HTML5_PREF_WANTS",
                "signatureTimestamp": sts,
            }
        },
        "contentCheckOk": True,
        "racyCheckOk": True,
    }).encode("utf-8")

    wc_headers = {
        "User-Agent": STREAM_UA,
        "Content-Type": "application/json",
        "X-Youtube-Client-Name": "62",
        "X-Youtube-Client-Version": WC_CLIENT_VERSION,
        "Origin": ORIGIN,
        "X-Origin": ORIGIN,
    }
    if auth:
        wc_headers["Authorization"] = auth

    resp_raw = ydl.urlopen(Request(f"{ORIGIN}/youtubei/v1/player?prettyPrint=false", data=wc_body, headers=wc_headers)).read().decode("utf-8", "ignore")
    data = json.loads(resp_raw)
    if ((data.get("playabilityStatus") or {}).get("status") or "").upper() != "OK":
        return None

    streaming = data.get("streamingData") or {}
    formats = streaming.get("adaptiveFormats") or streaming.get("formats") or []
    for cand in formats:
        if cand.get("itag") != target_itag:
            continue
        solved = _solve_format_url(cand, prep_path)
        if solved and _extract_clen(cand, solved) == target_clen:
            return solved
    return None


def _try_fast_tv_stream(
    ydl: yt_dlp.YoutubeDL,
    url: str,
    cookie_file: str,
    proxy_url: str,
    cache_dir: str,
    fmt_selector: str = "",
) -> tuple[str | None, str, dict, bool, str | None] | None:
    if proxy_url:
        return None
    video_id = _extract_video_id(url)
    if not video_id:
        return None

    _, prep_path, sts = _ensure_tv_session(ydl, cookie_file, cache_dir)
    if not prep_path or not os.path.isfile(prep_path):
        return None

    body = json.dumps({
        "context": {
            "client": {
                "clientName": "TVHTML5",
                "clientVersion": TV_CLIENT_VERSION,
                "userAgent": TV_UA,
                "hl": "en",
                "timeZone": "UTC",
                "utcOffsetMinutes": 0,
            }
        },
        "videoId": video_id,
        "playbackContext": {
            "contentPlaybackContext": {
                "html5Preference": "HTML5_PREF_WANTS",
                "signatureTimestamp": sts,
            }
        },
        "contentCheckOk": True,
        "racyCheckOk": True,
    }).encode("utf-8")

    headers = {
        "User-Agent": TV_UA,
        "Content-Type": "application/json",
        "X-Youtube-Client-Name": "7",
        "X-Youtube-Client-Version": TV_CLIENT_VERSION,
        "Origin": ORIGIN,
        "X-Origin": ORIGIN,
    }
    auth = _make_auth_header(ydl.cookiejar)
    if auth:
        headers["Authorization"] = auth

    resp_raw = ydl.urlopen(Request(f"{ORIGIN}/youtubei/v1/player?prettyPrint=false", data=body, headers=headers)).read().decode("utf-8", "ignore")
    data = json.loads(resp_raw)

    video_details = data.get("videoDetails") or {}
    if video_details.get("isLive") is True:
        return None, "m4a", {}, True, None

    if ((data.get("playabilityStatus") or {}).get("status") or "").upper() != "OK":
        return None

    streaming = data.get("streamingData") or {}
    formats = streaming.get("adaptiveFormats") or streaming.get("formats") or []
    require_mp4 = "ext=m4a" in fmt_selector and "ext=webm" not in fmt_selector
    prefer_low = "abr<=80" in fmt_selector
    primary_itags = (139, 140, 141) if prefer_low else (140, 141, 139)
    fmt = None
    for wanted_itag in primary_itags:
        fmt = next((f for f in formats if f.get("itag") == wanted_itag), None)
        if fmt:
            break
    if not fmt:
        fmt = next(
            (
                f
                for f in formats
                if str(f.get("mimeType") or "").lower().startswith("audio/mp4")
                and "opus" not in str(f.get("mimeType") or "").lower()
            ),
            None,
        )
    if not fmt and not require_mp4:
        fmt = next((f for f in formats if str(f.get("mimeType") or "").startswith("audio/")), None)
    if not fmt:
        return None

    final_url = _solve_format_url(fmt, prep_path)
    if not final_url:
        return None

    fast_start_url = None
    try:
        target_itag = int(fmt.get("itag") or 0)
        target_clen = _extract_clen(fmt, final_url)
        fast_start_url = _try_fast_web_creator_url(ydl, video_id, prep_path, sts, target_itag, target_clen, auth)
    except Exception:
        fast_start_url = None

    mime = str(fmt.get("mimeType") or "")
    ext = "m4a" if "mp4" in mime else ("webm" if "webm" in mime else "m4a")
    return final_url, ext, {"User-Agent": STREAM_UA}, False, fast_start_url


def _extract_stream_fields(info):
    if not isinstance(info, dict):
        return None, "m4a", {}, False
    if info.get("is_live") is True:
        return None, "m4a", {}, True
    raw_url = info.get("url")
    ext = info.get("ext") or "m4a"
    headers = info.get("http_headers") or {}
    if isinstance(raw_url, str) and raw_url.startswith("http"):
        return raw_url, str(ext), headers if isinstance(headers, dict) else {}, False
    req_fmts = info.get("requested_formats")
    if isinstance(req_fmts, list):
        for fmt_item in req_fmts:
            if not isinstance(fmt_item, dict):
                continue
            item_url = fmt_item.get("url")
            if isinstance(item_url, str) and item_url.startswith("http") and fmt_item.get("acodec") != "none":
                item_headers = fmt_item.get("http_headers") or headers
                return (
                    item_url,
                    str(fmt_item.get("ext") or ext),
                    item_headers if isinstance(item_headers, dict) else {},
                    False,
                )
    return None, str(ext), {}, False


def _send(payload: dict) -> None:
    PROTO_OUT.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    PROTO_OUT.flush()


def main() -> int:
    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id = None
            try:
                req = json.loads(line)
                req_id = req.get("id")
                url = str(req.get("url") or "").strip()
                if not url:
                    raise ValueError("Missing url")
                cookie_file = str(req.get("cookieFile") or "").strip()
                pot_base_url = str(req.get("potBaseUrl") or "").strip()
                proxy_url = str(req.get("proxyUrl") or "").strip()
                fmt = str(req.get("format") or "bestaudio[ext=m4a]/bestaudio").strip()
                cache_dir = str(req.get("cacheDir") or DEFAULT_CACHE_DIR).strip() or DEFAULT_CACHE_DIR

                ydl = _get_ydl(cookie_file, proxy_url, fmt, pot_base_url, cache_dir)
                fast = None
                try:
                    fast = _try_fast_tv_stream(ydl, url, cookie_file, proxy_url, cache_dir, fmt)
                except Exception as fast_exc:
                    sys.stderr.write(f"[ytdlp-daemon] fast path fallback: {str(fast_exc)[:180]}\n")

                if fast is not None:
                    stream_url, ext, headers, is_live, fast_start_url = fast
                    if is_live:
                        _send({"id": req_id, "ok": False, "isLive": True, "error": "Live stream rejected", "rssMb": _get_rss_mb()})
                        continue
                    if stream_url:
                        payload = {
                            "id": req_id,
                            "ok": True,
                            "url": stream_url,
                            "ext": ext,
                            "http_headers": headers,
                            "rssMb": _get_rss_mb(),
                        }
                        if fast_start_url:
                            payload["fastStartUrl"] = fast_start_url
                        _send(payload)
                        continue

                info = ydl.extract_info(url, download=False)
                stream_url, ext, headers, is_live = _extract_stream_fields(info)
                if is_live:
                    _send({"id": req_id, "ok": False, "isLive": True, "error": "Live stream rejected", "rssMb": _get_rss_mb()})
                elif stream_url:
                    _send({"id": req_id, "ok": True, "url": stream_url, "ext": ext, "http_headers": headers, "rssMb": _get_rss_mb()})
                else:
                    _send({"id": req_id, "ok": False, "error": "No playable stream URL extracted", "rssMb": _get_rss_mb()})
            except Exception as exc:
                _send({"id": req_id, "ok": False, "error": str(exc).strip()[:600] or type(exc).__name__, "rssMb": _get_rss_mb()})
    finally:
        _close_node_solver()
        for old_ydl in list(_ydl_cache.values()):
            try:
                old_ydl.close()
            except Exception:
                pass
        _ydl_cache.clear()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())