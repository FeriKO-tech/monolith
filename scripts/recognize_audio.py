#!/usr/bin/env python3
"""
ECHOLITH - Optional lightweight audio fingerprint recognizer using shazamio.
Gracefully prints {"matched": false, "reason": "engine_unavailable"} when shazamio
is not installed so the Node API route never crashes or returns HTTP 500.
"""
import asyncio
import json
import os
import sys


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


async def run_recognize(audio_path: str) -> dict:
    try:
        from shazamio import Shazam  # type: ignore
    except Exception:
        return {"matched": False, "reason": "engine_unavailable"}

    shazam = Shazam()
    if hasattr(shazam, "recognize"):
        out = await shazam.recognize(audio_path)
    else:
        out = await shazam.recognize_song(audio_path)

    track = out.get("track") if isinstance(out, dict) else None
    if not isinstance(track, dict):
        return {"matched": False, "reason": "not_found"}

    title = str(track.get("title") or "").strip()
    artist = str(track.get("subtitle") or "").strip()
    if not title:
        return {"matched": False, "reason": "not_found"}

    album = ""
    sections = track.get("sections")
    if isinstance(sections, list):
        for sec in sections:
            if not isinstance(sec, dict):
                continue
            metadata = sec.get("metadata")
            if isinstance(metadata, list):
                for item in metadata:
                    if isinstance(item, dict) and str(item.get("title") or "").lower() == "album":
                        album = str(item.get("text") or "").strip()
                        break
            if album:
                break

    images = track.get("images") if isinstance(track.get("images"), dict) else {}
    cover_url = str(images.get("coverarthq") or images.get("coverart") or "").strip()

    return {
        "matched": True,
        "engine": "shazamio",
        "title": title,
        "artist": artist or "Unknown Artist",
        "album": album,
        "coverUrl": cover_url,
    }


def main() -> None:
    if len(sys.argv) < 2:
        emit({"matched": False, "reason": "invalid_input"})
        return

    audio_path = sys.argv[1]
    if not audio_path or not os.path.isfile(audio_path):
        emit({"matched": False, "reason": "invalid_input"})
        return

    try:
        result = asyncio.run(run_recognize(audio_path))
        emit(result)
    except Exception:
        emit({"matched": False, "reason": "not_found"})


if __name__ == "__main__":
    main()
