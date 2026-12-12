"""Assemble a SCORM package (1.2 or 2004 4th Edition) from a course workdir.

Expects a course directory containing:
    course.json          - the course spec (see SKILL.md for schema)
    assets/slides/       - slideNNN.png / slideNNN.mp4 (from render_slides.py)
    assets/audio/        - slideNNN.mp3|m4a (from extract_media.py), optional

Produces:
    <coursedir>/package/          - staged, servable package (use preview.py on it)
    <coursedir>/<identifier>.zip  - the SCORM PIF, imsmanifest.xml at zip root

Usage:
    python build_package.py <coursedir> [--skill-root <path>] [--theme default]
"""
import argparse
import json
import os
import shutil
import sys
import zipfile
from xml.sax.saxutils import escape

from lxml import etree

WARN_MB = 500
MAX_MB = 4096  # Workday hard cap for SCORM zips


def build(coursedir, skill_root, theme):
    coursedir = os.path.abspath(coursedir)
    spec_path = os.path.join(coursedir, "course.json")
    with open(spec_path, encoding="utf-8") as f:
        course = json.load(f)
    _validate_spec(course, coursedir)

    staging = os.path.join(coursedir, "package")
    if os.path.isdir(staging):
        shutil.rmtree(staging)

    # 1. Player template
    shutil.copytree(os.path.join(skill_root, "templates", "player"), staging)

    # 2. Theme (css vars + logos)
    theme_dir = os.path.join(skill_root, "themes", theme)
    shutil.copy2(os.path.join(theme_dir, "theme.css"),
                 os.path.join(staging, "css", "theme.css"))
    brand_dir = os.path.join(staging, "assets", "brand")
    os.makedirs(brand_dir, exist_ok=True)
    for name in os.listdir(theme_dir):
        if name.lower().endswith((".png", ".svg", ".jpg")):
            shutil.copy2(os.path.join(theme_dir, name), os.path.join(brand_dir, name))

    # 3. Course assets
    for sub in ("slides", "audio"):
        src = os.path.join(coursedir, "assets", sub)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(staging, "assets", sub))

    # 4. Course data as a JS global (no fetch -> works in every LMS frame setup)
    os.makedirs(os.path.join(staging, "data"), exist_ok=True)
    with open(os.path.join(staging, "data", "course.js"), "w", encoding="utf-8") as f:
        f.write("window.COURSE = " + json.dumps(course, ensure_ascii=False, indent=2) + ";\n")

    # 5. Manifest
    files = _walk_files(staging)
    manifest = _manifest(course, files)
    manifest_path = os.path.join(staging, "imsmanifest.xml")
    with open(manifest_path, "w", encoding="utf-8") as f:
        f.write(manifest)
    etree.parse(manifest_path)  # hard-fail on malformed XML

    # 6. Zip (manifest at root)
    zip_path = os.path.join(coursedir, course["meta"]["identifier"] + ".zip")
    if os.path.exists(zip_path):
        os.unlink(zip_path)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for rel in _walk_files(staging):
            zf.write(os.path.join(staging, rel), rel)

    size_mb = _report(course, staging, zip_path)
    if size_mb > MAX_MB:
        os.unlink(zip_path)
        sys.exit(f"Build failed: {size_mb:.1f} MB exceeds Workday's {MAX_MB} MB "
                 "SCORM limit. The zip was deleted; the staged package was kept "
                 "for inspection.")
    return zip_path


def _validate_spec(course, coursedir):
    errors = []
    for s in course["slides"]:
        p = os.path.join(coursedir, "assets", *s["media"].split("/")[1:]) \
            if s["media"].startswith("assets/") else None
        if not p or not os.path.isfile(p):
            errors.append(f"slide {s['index']}: media file missing: {s['media']}")
        if s.get("audio"):
            a = os.path.join(coursedir, "assets", *s["audio"].split("/")[1:])
            if not os.path.isfile(a):
                errors.append(f"slide {s['index']}: audio file missing: {s['audio']}")
    ver = course["meta"]["scormVersion"]
    if ver not in ("1.2", "2004"):
        errors.append(f"meta.scormVersion must be '1.2' or '2004', got {ver!r}")
    quiz = course.get("quiz")
    if quiz and quiz.get("enabled"):
        for q in quiz["questions"]:
            n_opts = 2 if q["type"] == "true-false" else len(q.get("options", []))
            if not q.get("correct") or any(c >= n_opts for c in q["correct"]):
                errors.append(f"quiz question {q.get('id')}: bad 'correct' indexes")
    if errors:
        sys.exit("course.json validation failed:\n  " + "\n  ".join(errors))


def _walk_files(root):
    out = []
    for dirpath, _dirs, files in os.walk(root):
        for name in files:
            out.append(os.path.relpath(os.path.join(dirpath, name), root).replace("\\", "/"))
    return sorted(out)


def _manifest(course, files):
    ident = escape(course["meta"]["identifier"])
    title = escape(course["meta"]["title"])
    file_xml = "\n".join(f'      <file href="{escape(f)}"/>' for f in files)
    if course["meta"]["scormVersion"] == "1.2":
        return f"""<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="{ident}-manifest" version="1.2"
    xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
    xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.imsproject.org/xsd/imscp_rootv1p1p2 imscp_rootv1p1p2.xsd
                        http://www.adlnet.org/xsd/adlcp_rootv1p2 adlcp_rootv1p2.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="ORG-1">
    <organization identifier="ORG-1">
      <title>{title}</title>
      <item identifier="ITEM-1" identifierref="RES-1" isvisible="true">
        <title>{title}</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="RES-1" type="webcontent" adlcp:scormtype="sco" href="index.html">
{file_xml}
    </resource>
  </resources>
</manifest>
"""
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="{ident}-manifest" version="1"
    xmlns="http://www.imsglobal.org/xsd/imscp_v1p1"
    xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3"
    xmlns:adlseq="http://www.adlnet.org/xsd/adlseq_v1p3"
    xmlns:adlnav="http://www.adlnet.org/xsd/adlnav_v1p3"
    xmlns:imsss="http://www.imsglobal.org/xsd/imsss"
    xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
    xsi:schemaLocation="http://www.imsglobal.org/xsd/imscp_v1p1 imscp_v1p1.xsd
                        http://www.adlnet.org/xsd/adlcp_v1p3 adlcp_v1p3.xsd
                        http://www.adlnet.org/xsd/adlseq_v1p3 adlseq_v1p3.xsd
                        http://www.adlnet.org/xsd/adlnav_v1p3 adlnav_v1p3.xsd
                        http://www.imsglobal.org/xsd/imsss imsss_v1p0.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>2004 4th Edition</schemaversion>
  </metadata>
  <organizations default="ORG-1">
    <organization identifier="ORG-1">
      <title>{title}</title>
      <item identifier="ITEM-1" identifierref="RES-1" isvisible="true">
        <title>{title}</title>
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="RES-1" type="webcontent" adlcp:scormType="sco" href="index.html">
{file_xml}
    </resource>
  </resources>
</manifest>
"""


def _report(course, staging, zip_path):
    size_mb = os.path.getsize(zip_path) / (1024 * 1024)
    print(f"\nPackage: {zip_path}")
    print(f"  SCORM version : {course['meta']['scormVersion']}"
          f"{' (2004 4th Edition)' if course['meta']['scormVersion'] == '2004' else ''}")
    print(f"  Title         : {course['meta']['title']}")
    print(f"  Slides        : {len(course['slides'])}")
    quiz = course.get("quiz")
    print(f"  Quiz          : "
          + (f"{len(quiz['questions'])} questions, pass {quiz['passingScore']}%"
             if quiz and quiz.get("enabled") else "none"))
    print(f"  Completion    : {course['completion']['rule']}"
          + (f" ({course['completion']['slidesViewedPercent']}% viewed)"
             if course['completion']['rule'] == 'slides' else ""))
    print(f"  Navigation    : {course['navigation']}")
    print(f"  Size          : {size_mb:.1f} MB")
    if size_mb > MAX_MB:
        print(f"  ERROR: exceeds Workday's {MAX_MB} MB SCORM limit!")
    elif size_mb > WARN_MB:
        print(f"  WARNING: over {WARN_MB} MB — slow for remote learners; consider "
              "lowering video quality or PNG width.")
    print(f"  Staged at     : {staging}  (preview with: python scripts/preview.py \"{staging}\")")
    return size_mb


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("coursedir")
    ap.add_argument("--skill-root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    ap.add_argument("--theme", default="default")
    args = ap.parse_args()
    build(args.coursedir, args.skill_root, args.theme)


if __name__ == "__main__":
    main()
