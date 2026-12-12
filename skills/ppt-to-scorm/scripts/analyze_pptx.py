"""Inventory a .pptx deck for SCORM conversion planning.

Reads the OOXML directly (zipfile + lxml, no PowerPoint needed) and reports,
per slide: title, text, speaker notes, narration audio, embedded video,
whether real animations are present, and auto-advance timing.

Usage:
    python analyze_pptx.py <deck.pptx> [-o analysis.json]
"""
import argparse
import json
import os
import re
import sys
import zipfile

from lxml import etree

NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}
R_ID = "{%s}id" % NS["r"]

# Timing-tree behavior nodes that indicate a real visual animation
ANIM_TAGS = {"anim", "animClr", "animEffect", "animMotion", "animRot", "animScale", "set", "cmd"}


def _xml(zf, name):
    try:
        return etree.fromstring(zf.read(name))
    except KeyError:
        return None


def _rels(zf, part):
    """Relationships for a part, e.g. ppt/slides/slide1.xml -> its .rels map."""
    folder, base = os.path.split(part)
    rels_name = f"{folder}/_rels/{base}.rels"
    root = _xml(zf, rels_name)
    out = {}
    if root is not None:
        for rel in root.findall("rel:Relationship", NS):
            out[rel.get("Id")] = {"type": rel.get("Type"), "target": rel.get("Target"),
                                  "mode": rel.get("TargetMode", "Internal")}
    return out


def _slide_order(zf):
    """Ordered list of slide part names from presentation.xml."""
    pres = _xml(zf, "ppt/presentation.xml")
    rels = _rels(zf, "ppt/presentation.xml")
    order = []
    for sld in pres.findall(".//p:sldIdLst/p:sldId", NS):
        rel = rels.get(sld.get(R_ID))
        if rel:
            target = rel["target"].replace("../", "ppt/").lstrip("/")
            if not target.startswith("ppt/"):
                target = "ppt/" + target
            order.append(target)
    return order


def _texts(root):
    return [t.text for t in root.iter("{%s}t" % NS["a"]) if t.text and t.text.strip()]


def _title(root):
    for sp in root.iter("{%s}sp" % NS["p"]):
        ph = sp.find(".//p:nvSpPr/p:nvPr/p:ph", NS)
        if ph is not None and ph.get("type") in ("title", "ctrTitle"):
            parts = _texts(sp)
            if parts:
                return " ".join(parts)
    return None


def _media_shape_ids(root):
    """Shape ids of pictures that are audio/video objects (their timing nodes
    are playback plumbing, not visual animations)."""
    ids = set()
    for pic in root.iter("{%s}pic" % NS["p"]):
        nvpr = pic.find(".//p:nvPicPr/p:nvPr", NS)
        if nvpr is None:
            continue
        if nvpr.find("a:audioFile", NS) is not None or nvpr.find("a:videoFile", NS) is not None:
            cnv = pic.find(".//p:nvPicPr/p:cNvPr", NS)
            if cnv is not None:
                ids.add(cnv.get("id"))
    return ids


def _has_real_animation(root):
    timing = root.find("p:timing", NS)
    if timing is None:
        return False
    media_ids = _media_shape_ids(root)
    for node in timing.iter():
        tag = etree.QName(node).localname
        if tag not in ANIM_TAGS:
            continue
        spid = None
        tgt = node.find(".//p:tgtEl/p:spTgt", NS)
        if tgt is not None:
            spid = tgt.get("spid")
        if spid is not None and spid in media_ids:
            continue  # media playback command, not a visual animation
        return True
    return False


def _advance_ms(root):
    trans = root.find("p:transition", NS)
    if trans is not None and trans.get("advTm"):
        try:
            return int(trans.get("advTm"))
        except ValueError:
            pass
    return None


def _notes(zf, slide_part, rels):
    for rel in rels.values():
        if rel["type"].endswith("/notesSlide"):
            target = rel["target"].replace("../", "ppt/")
            root = _xml(zf, target)
            if root is not None:
                return "\n".join(_texts(root))
    return ""


def analyze(pptx_path):
    if pptx_path.lower().endswith(".ppt"):
        sys.exit("ERROR: legacy .ppt is not supported — open the file in PowerPoint "
                 "and Save As .pptx first.")
    zf = zipfile.ZipFile(pptx_path)
    result = {"file": os.path.abspath(pptx_path), "slides": [], "warnings": []}

    for i, part in enumerate(_slide_order(zf), start=1):
        root = _xml(zf, part)
        rels = _rels(zf, part)
        audio, video = [], []
        for rel in rels.values():
            target = rel["target"].replace("../", "ppt/")
            if rel["type"].endswith("/audio"):
                audio.append(target)
            elif rel["type"].endswith("/video"):
                if rel["mode"] == "External":
                    result["warnings"].append(
                        f"Slide {i}: linked (not embedded) video '{rel['target']}' "
                        "cannot be packaged — embed it or it will be dropped.")
                else:
                    video.append(target)
        animated = _has_real_animation(root)
        slide = {
            "n": i,
            "part": part,
            "title": _title(root),
            "text": " ".join(_texts(root)),
            "notes": _notes(zf, part, rels),
            "has_audio": bool(audio),
            "audio_parts": audio,
            "has_video": bool(video),
            "video_parts": video,
            "animated": animated,
            "advance_ms": _advance_ms(root),
            # animation or embedded video ⇒ render this slide as MP4
            "needs_video": animated or bool(video),
        }
        result["slides"].append(slide)

    result["slide_count"] = len(result["slides"])
    result["video_slide_count"] = sum(1 for s in result["slides"] if s["needs_video"])
    result["narrated_slide_count"] = sum(1 for s in result["slides"] if s["has_audio"])
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("pptx")
    ap.add_argument("-o", "--out", default=None, help="output JSON path (default: stdout)")
    args = ap.parse_args()
    result = analyze(args.pptx)
    text = json.dumps(result, indent=2, ensure_ascii=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"Wrote {args.out}: {result['slide_count']} slides, "
              f"{result['video_slide_count']} need video, "
              f"{result['narrated_slide_count']} narrated")
        for w in result["warnings"]:
            print("WARNING:", w)
    else:
        print(text)


if __name__ == "__main__":
    main()
