"""Extract per-slide narration audio from a .pptx and transcode to browser-safe MP3.

Only needed for slides that will be shown as PNG + audio (video-rendered slides
have narration baked into their MP4). Requires ffmpeg on PATH for transcoding;
files already in .mp3/.m4a are copied as-is unless --force-mp3.

Usage:
    python extract_media.py deck.pptx --analysis analysis.json -o outdir
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile

BROWSER_SAFE = {".mp3", ".m4a"}


def has_ffmpeg():
    return shutil.which("ffmpeg") is not None


def extract(pptx, analysis, outdir, force_mp3=False):
    os.makedirs(outdir, exist_ok=True)
    zf = zipfile.ZipFile(pptx)
    audio_map = {}
    warnings = []

    for slide in analysis["slides"]:
        if slide["needs_video"] or not slide["has_audio"]:
            continue
        part = slide["audio_parts"][0]
        if len(slide["audio_parts"]) > 1:
            warnings.append(f"Slide {slide['n']}: multiple audio files; using first "
                            f"({os.path.basename(part)}) as narration.")
        ext = os.path.splitext(part)[1].lower()
        n = slide["n"]
        if ext in BROWSER_SAFE and not force_mp3:
            dest = os.path.join(outdir, f"slide{n:03d}{ext}")
            with open(dest, "wb") as f:
                f.write(zf.read(part))
        else:
            if not has_ffmpeg():
                sys.exit(f"ERROR: slide {n} audio is {ext} and needs transcoding, "
                         "but ffmpeg is not on PATH.")
            with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
                tmp.write(zf.read(part))
                tmp_path = tmp.name
            dest = os.path.join(outdir, f"slide{n:03d}.mp3")
            try:
                subprocess.run(
                    ["ffmpeg", "-y", "-loglevel", "error", "-i", tmp_path,
                     "-codec:a", "libmp3lame", "-q:a", "4", dest],
                    check=True)
            finally:
                os.unlink(tmp_path)
        audio_map[n] = dest
        print(f"audio slide {n} -> {os.path.basename(dest)}")

    result = {"audio": audio_map, "warnings": warnings}
    with open(os.path.join(outdir, "audio_manifest.json"), "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)
    for w in warnings:
        print("WARNING:", w)
    print(f"Done: {len(audio_map)} narration tracks -> {outdir}")
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("pptx")
    ap.add_argument("--analysis", required=True)
    ap.add_argument("-o", "--outdir", required=True)
    ap.add_argument("--force-mp3", action="store_true",
                    help="transcode everything to mp3 even if already browser-safe")
    args = ap.parse_args()
    with open(args.analysis, encoding="utf-8") as f:
        analysis = json.load(f)
    extract(args.pptx, analysis, args.outdir, force_mp3=args.force_mp3)


if __name__ == "__main__":
    main()
