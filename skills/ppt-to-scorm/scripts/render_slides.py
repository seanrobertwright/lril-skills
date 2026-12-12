"""Render deck slides to PNG (and animated/video slides to MP4) via PowerPoint COM.

Requires desktop PowerPoint. PNG export is per-slide and pixel-perfect (final
animation state). Slides listed as video slides are rendered to MP4 by copying
the deck, deleting every other slide, and using PowerPoint's CreateVideo —
which preserves animations, transitions, narration, and timing exactly.

Usage:
    python render_slides.py deck.pptx -o outdir --analysis analysis.json
    python render_slides.py deck.pptx -o outdir --video-slides 3,7 --width 1920
"""
import argparse
import json
import os
import shutil
import sys
import tempfile
import time

import pythoncom
import win32com.client

# CreateVideoStatus constants (PpMediaTaskStatus)
STATUS_DONE = 3
STATUS_FAILED = 4


def render(pptx, outdir, video_slides, width=1920, video_quality=85, fps=30):
    pptx = os.path.abspath(pptx)
    outdir = os.path.abspath(outdir)
    os.makedirs(outdir, exist_ok=True)
    height = int(width * 9 / 16)
    manifest = {"slides": {}, "videos": {}}

    pythoncom.CoInitialize()
    app = win32com.client.Dispatch("PowerPoint.Application")
    try:
        pres = app.Presentations.Open(pptx, ReadOnly=True, WithWindow=False)
        try:
            count = pres.Slides.Count
            for i in range(1, count + 1):
                png = os.path.join(outdir, f"slide{i:03d}.png")
                pres.Slides(i).Export(png, "PNG", width, height)
                manifest["slides"][i] = png
                print(f"PNG  slide {i}/{count}")
        finally:
            pres.Close()

        for i in sorted(set(video_slides)):
            mp4 = os.path.join(outdir, f"slide{i:03d}.mp4")
            _render_slide_video(app, pptx, i, mp4, height=1080, fps=fps,
                                quality=video_quality)
            manifest["videos"][i] = mp4
            print(f"MP4  slide {i}")
    finally:
        try:
            app.Quit()
        except Exception:
            pass
        pythoncom.CoUninitialize()
    return manifest


def _render_slide_video(app, pptx, slide_n, out_mp4, height, fps, quality):
    """Copy the deck, keep only slide_n, CreateVideo it."""
    tmpdir = tempfile.mkdtemp(prefix="scorm_vid_")
    try:
        tmp_pptx = os.path.join(tmpdir, "single.pptx")
        shutil.copy2(pptx, tmp_pptx)
        pres = app.Presentations.Open(tmp_pptx, ReadOnly=False, WithWindow=False)
        try:
            for j in range(pres.Slides.Count, 0, -1):
                if j != slide_n:
                    pres.Slides(j).Delete()
            # UseTimingsAndNarrations=True keeps recorded narration + animation
            # timing; 5s default for slides with no timing of their own.
            pres.CreateVideo(out_mp4, True, 5, height, fps, quality)
            deadline = time.time() + 600
            while time.time() < deadline:
                status = pres.CreateVideoStatus
                if status == STATUS_DONE:
                    return
                if status == STATUS_FAILED:
                    raise RuntimeError(f"CreateVideo failed for slide {slide_n}")
                time.sleep(1)
            raise RuntimeError(f"CreateVideo timed out for slide {slide_n}")
        finally:
            pres.Close()
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("pptx")
    ap.add_argument("-o", "--outdir", required=True)
    ap.add_argument("--analysis", help="analysis.json from analyze_pptx.py; "
                    "slides flagged needs_video are rendered as MP4")
    ap.add_argument("--video-slides", default="",
                    help="comma-separated 1-based slide numbers to render as MP4")
    ap.add_argument("--width", type=int, default=1920, help="PNG export width")
    args = ap.parse_args()

    video_slides = []
    if args.analysis:
        with open(args.analysis, encoding="utf-8") as f:
            analysis = json.load(f)
        video_slides = [s["n"] for s in analysis["slides"] if s["needs_video"]]
    if args.video_slides:
        video_slides += [int(x) for x in args.video_slides.split(",") if x.strip()]

    manifest = render(args.pptx, args.outdir, video_slides, width=args.width)
    out = os.path.join(args.outdir, "render_manifest.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(f"Done: {len(manifest['slides'])} PNGs, {len(manifest['videos'])} MP4s -> {args.outdir}")


if __name__ == "__main__":
    main()
