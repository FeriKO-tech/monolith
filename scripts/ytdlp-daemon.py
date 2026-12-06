#!/usr/bin/env python3
"""MONOLITH — Persistent warm yt-dlp JSON-lines worker daemon.

Imports yt_dlp once at process boot, caches up to 2 warm YoutubeDL instances (LRU),
and keeps stdout strictly reserved for newline-delimited JSON protocol messages.
"""
from collections import OrderedDict
import json
import os
import sys

# Isolate protocol stdout so any print() from yt_dlp or third-party plugins goes to stderr
PROTO_OUT = sys.stdout
sys.stdout = sys.stderr

try:
    import resource
except ImportError:  # Windows fallback
    resource = None

import yt_dlp  # noqa: E402

MAX_YDL_INSTANCES = 2
DEFAULT_CACHE_DIR = '/tmp/yt-dlp-cache'
_ydl_cache: 'OrderedDict[tuple, yt_dlp.YoutubeDL]' = OrderedDict()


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
        with open('/proc/self/statm', 'r', encoding='ascii') as fh:
            parts = fh.read().split()
        if len(parts) >= 2:
            pages = int(parts[1])
            page_size = os.sysconf('SC_PAGE_SIZE')
            return round((pages * page_size) / (1024.0 * 1024.0), 1)
    except Exception:
        pass
    if resource is not None:
        try:
            raw = float(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
            if sys.platform == 'darwin':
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

    argv = ['--ignore-config']
    if pot_base_url:
        argv.extend(['--extractor-args', f'youtubepot-bgutilhttp:base_url={pot_base_url}'])
    if cookie_file:
        argv.extend(['--cookies', cookie_file])
    if proxy_url:
        argv.extend(['--proxy', proxy_url])
    argv.extend([
        '--js-runtimes', 'node',
        '--cache-dir', cache_dir,
        '--force-ipv4',
        '--no-playlist',
        '--no-warnings',
        '-q',
        '-f', fmt,
    ])

    ydl_opts = yt_dlp.parse_options(argv).ydl_opts
    ydl_opts['logger'] = _LOGGER
    ydl_opts['quiet'] = True
    ydl_opts['no_warnings'] = True
    ydl_opts['no_color'] = True
    ydl_opts['noprogress'] = True

    ydl = yt_dlp.YoutubeDL(ydl_opts)
    _ydl_cache[key] = ydl
    return ydl


def _extract_stream_fields(info):
    if not isinstance(info, dict):
        return None, 'm4a', {}, False
    if info.get('is_live') is True:
        return None, 'm4a', {}, True
    raw_url = info.get('url')
    ext = info.get('ext') or 'm4a'
    headers = info.get('http_headers') or {}
    if isinstance(raw_url, str) and raw_url.startswith('http'):
        return raw_url, str(ext), headers if isinstance(headers, dict) else {}, False
    req_fmts = info.get('requested_formats')
    if isinstance(req_fmts, list):
        for fmt_item in req_fmts:
            if not isinstance(fmt_item, dict):
                continue
            item_url = fmt_item.get('url')
            if isinstance(item_url, str) and item_url.startswith('http') and fmt_item.get('acodec') != 'none':
                item_headers = fmt_item.get('http_headers') or headers
                return (
                    item_url,
                    str(fmt_item.get('ext') or ext),
                    item_headers if isinstance(item_headers, dict) else {},
                    False,
                )
    return None, str(ext), {}, False


def _send(payload: dict) -> None:
    PROTO_OUT.write(json.dumps(payload, ensure_ascii=False, separators=(',', ':')) + '\n')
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
                req_id = req.get('id')
                url = str(req.get('url') or '').strip()
                if not url:
                    raise ValueError('Missing url')
                cookie_file = str(req.get('cookieFile') or '').strip()
                pot_base_url = str(req.get('potBaseUrl') or '').strip()
                proxy_url = str(req.get('proxyUrl') or '').strip()
                fmt = str(req.get('format') or 'bestaudio[ext=m4a]/bestaudio').strip()
                cache_dir = str(req.get('cacheDir') or DEFAULT_CACHE_DIR).strip() or DEFAULT_CACHE_DIR

                ydl = _get_ydl(cookie_file, proxy_url, fmt, pot_base_url, cache_dir)
                info = ydl.extract_info(url, download=False)
                stream_url, ext, headers, is_live = _extract_stream_fields(info)
                if is_live:
                    _send({'id': req_id, 'ok': False, 'isLive': True, 'error': 'Live stream rejected', 'rssMb': _get_rss_mb()})
                elif stream_url:
                    _send({'id': req_id, 'ok': True, 'url': stream_url, 'ext': ext, 'http_headers': headers, 'rssMb': _get_rss_mb()})
                else:
                    _send({'id': req_id, 'ok': False, 'error': 'No playable stream URL extracted', 'rssMb': _get_rss_mb()})
            except Exception as exc:
                _send({'id': req_id, 'ok': False, 'error': str(exc).strip()[:600] or type(exc).__name__, 'rssMb': _get_rss_mb()})
    finally:
        for old_ydl in list(_ydl_cache.values()):
            try:
                old_ydl.close()
            except Exception:
                pass
        _ydl_cache.clear()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
