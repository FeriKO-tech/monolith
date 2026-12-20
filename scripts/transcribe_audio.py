#!/usr/bin/env python3
"""
ECHOLITH - Lightweight free Speech-to-Text helper using SpeechRecognition.
Accepts a pre-encoded 16 kHz mono .flac file (produced by ffmpeg) and sends it
to Google Web Speech via SpeechRecognition WITHOUT PyAudio and WITHOUT invoking
the external flac binary (works reliably on both x86_64 and ARM64 Oracle VPS).
"""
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


def map_language(raw_lang: str) -> str:
    clean = (raw_lang or "").strip().lower()
    if clean.startswith("ru"):
        return LANG_MAP["ru"]
    if clean.startswith("uk") or clean.startswith("ua"):
        return LANG_MAP["uk"]
    return LANG_MAP["en"]


def main() -> None:
    if len(sys.argv) < 2:
        emit({"ok": False, "reason": "error"})
        return

    audio_path = sys.argv[1]
    raw_lang = sys.argv[2] if len(sys.argv) >= 3 else "en"
    lang_code = map_language(raw_lang)

    if not audio_path or not os.path.isfile(audio_path):
        emit({"ok": False, "reason": "error"})
        return

    try:
        import speech_recognition as sr  # type: ignore
    except Exception:
        emit({"ok": False, "reason": "engine_unavailable"})
        return

    class PreEncodedFlacAudioData(sr.AudioData):
        """Returns already-encoded 16 kHz mono FLAC bytes without spawning the flac binary."""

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

        text = recognizer.recognize_google(audio_data, language=lang_code)
        cleaned = " ".join(str(text or "").split()).strip()
        if cleaned:
            emit({"ok": True, "text": cleaned, "engine": "google-web-speech"})
        else:
            emit({"ok": False, "reason": "empty"})
    except sr.UnknownValueError:
        emit({"ok": False, "reason": "empty"})
    except sr.RequestError as exc:
        msg = str(exc).lower()
        if "timed out" in msg or "timeout" in msg:
            emit({"ok": False, "reason": "timeout"})
        else:
            emit({"ok": False, "reason": "error"})
    except Exception:
        emit({"ok": False, "reason": "error"})


if __name__ == "__main__":
    main()
