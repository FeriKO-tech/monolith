#!/usr/bin/env python3
"""
ECHOLITH - Lightweight free Speech-to-Text helper using SpeechRecognition.
Accepts a pre-encoded mono .flac file (produced by wavToFlac.ts or ffmpeg) and sends it
to Google Web Speech via SpeechRecognition WITHOUT PyAudio and WITHOUT invoking
the external flac binary (works reliably on both x86_64 and ARM64 Oracle VPS).
Supports single-language mode (ru / uk / en) and parallel bilingual auto mode
with Google confidence scoring so Russian and English song names are both recognized
accurately regardless of UI language.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import sys


LANG_MAP = {
    "ru": "ru-RU",
    "uk": "uk-UA",
    "en": "en-US",
}


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def map_single_language(raw_lang: str) -> str:
    clean = (raw_lang or "").strip().lower()
    if clean.startswith("ru"):
        return LANG_MAP["ru"]
    if clean.startswith("uk") or clean.startswith("ua"):
        return LANG_MAP["uk"]
    return LANG_MAP["en"]


def resolve_candidate_languages(raw_lang: str, hint_lang: str) -> list[str]:
    clean = (raw_lang or "").strip().lower()
    if clean and clean != "auto":
        return [map_single_language(clean)]
    primary = map_single_language(hint_lang or "ru")
    secondary = "en-US" if primary != "en-US" else "ru-RU"
    return [primary, secondary]


def extract_best_alternative(raw_result) -> tuple[str, float]:
    """Extracts (transcript, confidence) from SpeechRecognition show_all=True output."""
    if not raw_result:
        return "", 0.0
    if isinstance(raw_result, str):
        cleaned = " ".join(raw_result.split()).strip()
        return (cleaned, 0.75) if cleaned else ("", 0.0)
    if not isinstance(raw_result, dict):
        return "", 0.0

    results = raw_result.get("alternative")
    if not isinstance(results, list):
        outer = raw_result.get("result")
        if isinstance(outer, list):
            for entry in outer:
                if isinstance(entry, dict) and isinstance(entry.get("alternative"), list):
                    results = entry["alternative"]
                    break
    if not isinstance(results, list):
        return "", 0.0

    best_text = ""
    best_score = -1.0
    for idx, alt in enumerate(results):
        if not isinstance(alt, dict):
            continue
        text = " ".join(str(alt.get("transcript") or "").split()).strip()
        if not text:
            continue
        raw_conf = alt.get("confidence")
        if isinstance(raw_conf, (int, float)) and raw_conf > 0:
            score = float(raw_conf)
        else:
            # First alternative returned by Google without explicit confidence is highest rank
            score = max(0.50, 0.78 - idx * 0.08)
        if score > best_score:
            best_score = score
            best_text = text

    return best_text, max(0.0, best_score)


def main() -> None:
    if len(sys.argv) < 2:
        emit({"ok": False, "reason": "error"})
        return

    audio_path = sys.argv[1]
    raw_lang = sys.argv[2] if len(sys.argv) >= 3 else "auto"
    hint_lang = sys.argv[3] if len(sys.argv) >= 4 else "ru"
    candidate_langs = resolve_candidate_languages(raw_lang, hint_lang)

    if not audio_path or not os.path.isfile(audio_path):
        emit({"ok": False, "reason": "error"})
        return

    try:
        import speech_recognition as sr  # type: ignore
    except Exception:
        emit({"ok": False, "reason": "engine_unavailable"})
        return

    class PreEncodedFlacAudioData(sr.AudioData):
        """Returns already-encoded mono FLAC bytes without spawning the flac binary."""

        def __init__(self, flac_bytes: bytes, sample_rate: int = 16000) -> None:
            super().__init__(b"\x00\x00", sample_rate, 2)
            self._flac_bytes = flac_bytes

        def get_flac_data(self, convert_rate=None, convert_width=None) -> bytes:
            return self._flac_bytes

    recognizer = sr.Recognizer()
    ext = os.path.splitext(audio_path)[1].lower()

    try:
        if ext == ".flac":
            with open(audio_path, "rb") as fh:
                flac_bytes = fh.read()
            if not flac_bytes:
                emit({"ok": False, "reason": "empty"})
                return
            sample_rate = 16000
            if len(flac_bytes) >= 22 and flac_bytes[:4] == b"fLaC":
                parsed_sr = (
                    (flac_bytes[18] << 12)
                    | (flac_bytes[19] << 4)
                    | (flac_bytes[20] >> 4)
                )
                if 8000 <= parsed_sr <= 48000:
                    sample_rate = parsed_sr
            audio_data = PreEncodedFlacAudioData(flac_bytes, sample_rate=sample_rate)
        else:
            with sr.AudioFile(audio_path) as source:
                audio_data = recognizer.record(source)

        def query_lang(lang_code: str) -> tuple[str, float, str | None]:
            try:
                raw = recognizer.recognize_google(audio_data, language=lang_code, show_all=True)
                text, conf = extract_best_alternative(raw)
                return text, conf, None
            except sr.UnknownValueError:
                return "", 0.0, "empty"
            except sr.RequestError as exc:
                msg = str(exc).lower()
                if "timed out" in msg or "timeout" in msg:
                    return "", 0.0, "timeout"
                return "", 0.0, "error"
            except Exception:
                return "", 0.0, "error"

        outcomes: list[tuple[str, str, float, str | None]] = []
        if len(candidate_langs) == 1:
            t_text, t_conf, t_err = query_lang(candidate_langs[0])
            outcomes.append((candidate_langs[0], t_text, t_conf, t_err))
        else:
            with ThreadPoolExecutor(max_workers=2) as pool:
                futures = [(lc, pool.submit(query_lang, lc)) for lc in candidate_langs]
                for lc, fut in futures:
                    t_text, t_conf, t_err = fut.result()
                    outcomes.append((lc, t_text, t_conf, t_err))

        best_text = ""
        best_weighted = -1.0
        saw_timeout = False
        saw_error = False

        for idx, (_lc, text, conf, err_kind) in enumerate(outcomes):
            if err_kind == "timeout":
                saw_timeout = True
            elif err_kind == "error":
                saw_error = True
            if not text:
                continue
            # Slight tie-break nudge for the primary hint language when confidences are near-equal
            weighted = conf + (0.025 if idx == 0 else 0.0)
            if weighted > best_weighted:
                best_weighted = weighted
                best_text = text

        if best_text:
            emit({"ok": True, "text": best_text, "engine": "google-web-speech"})
        elif saw_timeout:
            emit({"ok": False, "reason": "timeout"})
        elif saw_error:
            emit({"ok": False, "reason": "error"})
        else:
            emit({"ok": False, "reason": "empty"})
    except Exception:
        emit({"ok": False, "reason": "error"})


if __name__ == "__main__":
    main()
