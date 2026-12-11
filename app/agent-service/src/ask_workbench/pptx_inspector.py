"""OOXML PowerPoint (.pptx) programmatic inspector & visual slide preview renderer.

Zero-external-dependency OpenXML parser (zipfile + xml.etree.ElementTree) paired with
Pillow visual slide rendering (and optional LibreOffice rasterization if available)
so both LLM-as-a-Judge and the Eval Dashboard can inspect `.pptx` decks structurally
("as Python") and visually ("as images"), as well as extract WYSIWYG slide images from
HTML mockup previews (e.g. `design_options_preview.html`).
"""

from __future__ import annotations

import base64
import html as html_lib
from io import BytesIO
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import tempfile
from typing import Any
import xml.etree.ElementTree as ET
import zipfile

from PIL import Image, ImageDraw, ImageFont

_P_NS = "http://schemas.openxmlformats.org/presentationml/2006/main"
_A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
_R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_C_NS = "http://schemas.openxmlformats.org/drawingml/2006/chart"
_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"

_NS = {"p": _P_NS, "a": _A_NS, "r": _R_NS, "c": _C_NS}
_REL_ID_ATTR = f"{{{_R_NS}}}id"
_REL_EMBED_ATTR = f"{{{_R_NS}}}embed"
_EMU_PER_INCH = 914400.0
_EMU_PER_PT = 12700.0

_HTML_SECTION_RE = re.compile(
    r'<section[^>]+id=["\']panel-([^"\']+)["\'][^>]*>(.*?)</section>',
    re.IGNORECASE | re.DOTALL,
)
_HTML_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE | re.DOTALL)
_HTML_DATA_SRC_RE = re.compile(
    r'\bsrc=["\']data:(image/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)["\']',
    re.IGNORECASE | re.DOTALL,
)
_HTML_CLASS_ATTR_RE = re.compile(r'\bclass=["\']([^"\']*)["\']', re.IGNORECASE)
_HTML_DATA_IMG_RE = re.compile(
    r'<img[^>]+src=["\']data:(image/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)["\']',
    re.IGNORECASE | re.DOTALL,
)
_HTML_BANNER_TITLE_RE = re.compile(
    r'<div[^>]+class=["\'][^"\']*opt-summary-banner[^"\']*["\'][^>]*>.*?<h2[^>]*>(.*?)</h2>(?:\s*<p[^>]*>(.*?)</p>)?',
    re.IGNORECASE | re.DOTALL,
)
_HTML_SLIDE_CARD_RE = re.compile(
    r'<article[^>]+data-slide-num=["\'](\d+)["\'][^>]*>(.*?)</article>',
    re.IGNORECASE | re.DOTALL,
)
_HTML_CODE_DRAWER_RE = re.compile(
    r'<details[^>]+class=["\'][^"\']*code-drawer[^"\']*["\'][^>]*>.*?<pre[^>]*>(.*?)</pre>.*?</details>',
    re.IGNORECASE | re.DOTALL,
)
_HTML_TAG_STRIP_RE = re.compile(r"<[^>]+>")


def _open_zip(source: Path | bytes | BytesIO) -> zipfile.ZipFile:
    if isinstance(source, Path):
        if not source.is_file():
            raise FileNotFoundError(f"PowerPoint file not found: {source}")
        return zipfile.ZipFile(source, "r")
    if isinstance(source, bytes):
        if not source:
            raise ValueError("PowerPoint content is empty.")
        return zipfile.ZipFile(BytesIO(source), "r")
    return zipfile.ZipFile(source, "r")


def _resolve_rel_target(base_part: str, target: str) -> str:
    base_dir = PurePosixPath(base_part).parent
    joined = (base_dir / target).as_posix()
    parts: list[str] = []
    for seg in joined.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            if parts:
                parts.pop()
        else:
            parts.append(seg)
    return "/".join(parts)


def _read_rels(zf: zipfile.ZipFile, part_path: str) -> dict[str, tuple[str, str]]:
    """Return {rel_id: (rel_type, resolved_target_path)} for a zip XML part."""
    p = PurePosixPath(part_path)
    rels_path = f"{p.parent.as_posix()}/_rels/{p.name}.rels".lstrip("/")
    if rels_path not in zf.namelist():
        return {}
    try:
        root = ET.fromstring(zf.read(rels_path))
    except ET.ParseError:
        return {}
    out: dict[str, tuple[str, str]] = {}
    for rel in root:
        if not rel.tag.endswith("Relationship"):
            continue
        rid = rel.attrib.get("Id", "")
        rtype = rel.attrib.get("Type", "")
        target = rel.attrib.get("Target", "")
        if rid and target:
            resolved = target.lstrip("/") if target.startswith("/") else _resolve_rel_target(part_path, target)
            out[rid] = (rtype, resolved)
    return out


def _emu_to_in(val: str | int | None) -> float:
    if val is None:
        return 0.0
    try:
        return round(int(val) / _EMU_PER_INCH, 2)
    except (TypeError, ValueError):
        return 0.0


def _aspect_label(w_in: float, h_in: float) -> str:
    if w_in <= 0 or h_in <= 0:
        return "unknown"
    ratio = w_in / h_in
    if abs(ratio - (16.0 / 9.0)) < 0.08:
        return "16:9"
    if abs(ratio - (4.0 / 3.0)) < 0.08:
        return "4:3"
    if abs(ratio - (16.0 / 10.0)) < 0.08:
        return "16:10"
    return f"{ratio:.2f}:1"


def _hex_to_rgb(hex_str: str | None) -> tuple[int, int, int] | None:
    if not hex_str:
        return None
    s = hex_str.strip().lstrip("#")
    if len(s) != 6:
        return None
    try:
        return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
    except ValueError:
        return None


def _extract_srgb(el: ET.Element | None) -> str | None:
    if el is None:
        return None
    srgb = el.find(".//a:srgbClr", _NS)
    if srgb is not None and srgb.attrib.get("val"):
        return f"#{srgb.attrib['val'].upper()}"
    return None


def _parse_xfrm(xfrm: ET.Element | None) -> tuple[float, float, float, float]:
    if xfrm is None:
        return (0.0, 0.0, 0.0, 0.0)
    off = xfrm.find("a:off", _NS)
    ext = xfrm.find("a:ext", _NS)
    left = _emu_to_in(off.attrib.get("x") if off is not None else None)
    top = _emu_to_in(off.attrib.get("y") if off is not None else None)
    width = _emu_to_in(ext.attrib.get("cx") if ext is not None else None)
    height = _emu_to_in(ext.attrib.get("cy") if ext is not None else None)
    return (left, top, width, height)


def _extract_chart_info(zf: zipfile.ZipFile, chart_path: str) -> dict[str, Any]:
    if chart_path not in zf.namelist():
        return {"path": chart_path, "chart_type": "unknown", "title": "", "series": []}
    try:
        root = ET.fromstring(zf.read(chart_path))
    except ET.ParseError:
        return {"path": chart_path, "chart_type": "invalid_xml", "title": "", "series": []}

    title_texts = [
        (t.text or "").strip()
        for t in root.findall(".//c:chart/c:title//a:t", _NS)
        if (t.text or "").strip()
    ]
    title = " ".join(title_texts).strip()

    plot = root.find(".//c:chart/c:plotArea", _NS)
    chart_type = "unknown"
    series_list: list[dict[str, Any]] = []
    if plot is not None:
        for child in plot:
            local = child.tag.split("}", 1)[-1]
            if local.endswith("Chart") or local == "surface3DChart":
                chart_type = local
                for ser in child.findall("c:ser", _NS):
                    ser_name_el = ser.find(".//c:tx//c:v", _NS)
                    if ser_name_el is None:
                        ser_name_el = ser.find(".//c:tx//a:t", _NS)
                    ser_name = (ser_name_el.text or "").strip() if ser_name_el is not None else ""
                    cats = [
                        (v.text or "").strip()
                        for v in ser.findall(".//c:cat//c:pt/c:v", _NS)[:8]
                        if (v.text or "").strip()
                    ]
                    vals = [
                        (v.text or "").strip()
                        for v in ser.findall(".//c:val//c:pt/c:v", _NS)[:8]
                        if (v.text or "").strip()
                    ]
                    series_list.append({"name": ser_name, "categories": cats, "values": vals})
    return {
        "path": chart_path,
        "chart_type": chart_type,
        "title": title,
        "series": series_list,
    }


def _extract_notes_text(zf: zipfile.ZipFile, notes_path: str) -> str:
    if notes_path not in zf.namelist():
        return ""
    try:
        root = ET.fromstring(zf.read(notes_path))
    except ET.ParseError:
        return ""
    lines: list[str] = []
    for sp in root.findall(".//p:sp", _NS):
        ph = sp.find(".//p:nvPr/p:ph", _NS)
        if ph is not None and ph.attrib.get("type") == "sldNum":
            continue
        paras = []
        for p in sp.findall(".//p:txBody/a:p", _NS):
            txt = "".join((t.text or "") for t in p.findall(".//a:t", _NS)).strip()
            if txt:
                paras.append(txt)
        if paras:
            lines.append("\n".join(paras))
    return "\n".join(lines).strip()


def _shapes_overlap_ratio(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    if aw <= 0.05 or ah <= 0.05 or bw <= 0.05 or bh <= 0.05:
        return 0.0
    ix1 = max(ax, bx)
    iy1 = max(ay, by)
    ix2 = min(ax + aw, bx + bw)
    iy2 = min(ay + ah, by + bh)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = (ix2 - ix1) * (iy2 - iy1)
    min_area = min(aw * ah, bw * bh)
    return inter / min_area if min_area > 0 else 0.0


def _try_libreoffice_rasterize(pptx_path: Path, out_dir: Path, file_prefix: str) -> list[dict[str, Any]]:
    """Optionally rasterize via LibreOffice + pdftoppm when installed on the host."""
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    pdftoppm = shutil.which("pdftoppm")
    if not soffice or not pdftoppm:
        return []
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        try:
            subprocess.run(
                [soffice, "--headless", "--convert-to", "pdf", "--outdir", str(td_path), str(pptx_path)],
                check=True,
                capture_output=True,
                timeout=60,
            )
            pdfs = list(td_path.glob("*.pdf"))
            if not pdfs:
                return []
            prefix_path = out_dir / file_prefix
            subprocess.run(
                [pdftoppm, "-png", "-r", "120", str(pdfs[0]), str(prefix_path)],
                check=True,
                capture_output=True,
                timeout=60,
            )
            pngs = sorted(out_dir.glob(f"{file_prefix}-*.png"))
            out: list[dict[str, Any]] = []
            for idx, p in enumerate(pngs, 1):
                final_name = f"{file_prefix}_{idx}.png"
                final_path = out_dir / final_name
                p.replace(final_path)
                out.append(
                    {
                        "slide": idx,
                        "filename": final_name,
                        "path": str(final_path),
                        "mime_type": "image/png",
                        "renderer": "libreoffice",
                    }
                )
            return out
        except Exception:
            return []


def _load_font(size_px: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for cand in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ):
        if Path(cand).is_file():
            try:
                return ImageFont.truetype(cand, max(10, size_px))
            except Exception:
                pass
    return ImageFont.load_default()


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int) -> list[str]:
    if max_width <= 20:
        return [text]
    lines: list[str] = []
    for raw_line in text.splitlines() or [""]:
        words = raw_line.split(" ")
        cur = ""
        for w in words:
            trial = f"{cur} {w}".strip() if cur else w
            try:
                bbox = draw.textbbox((0, 0), trial, font=font)
                tw = bbox[2] - bbox[0]
            except Exception:
                tw = len(trial) * 7
            if tw <= max_width or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = w
        if cur:
            lines.append(cur)
    return lines or [""]


def _render_slide_thumbnail_pillow(
    *,
    zf: zipfile.ZipFile | None,
    slide_info: dict[str, Any],
    slide_w_in: float,
    slide_h_in: float,
    out_path: Path,
) -> dict[str, Any]:
    """Render an accurate proportional visual preview PNG of a slide using Pillow."""
    canvas_w = 960
    ratio = (slide_h_in / slide_w_in) if slide_w_in > 0 else (9.0 / 16.0)
    canvas_h = max(360, int(round(canvas_w * ratio)))
    sx = canvas_w / max(1.0, slide_w_in)
    sy = canvas_h / max(1.0, slide_h_in)

    bg_rgb = _hex_to_rgb(slide_info.get("background_hex")) or (249, 250, 251)
    img = Image.new("RGB", (canvas_w, canvas_h), bg_rgb)
    draw = ImageDraw.Draw(img)

    for sh in slide_info.get("shapes") or []:
        left = float(sh.get("left_in", 0.0))
        top = float(sh.get("top_in", 0.0))
        width = float(sh.get("width_in", 0.0))
        height = float(sh.get("height_in", 0.0))
        if width <= 0.05 or height <= 0.05:
            continue
        x1 = int(round(left * sx))
        y1 = int(round(top * sy))
        x2 = int(round((left + width) * sx))
        y2 = int(round((top + height) * sy))

        stype = sh.get("type")
        if stype == "picture" and zf is not None and sh.get("media_path") in zf.namelist():
            try:
                pic_bytes = zf.read(sh["media_path"])
                pic = Image.open(BytesIO(pic_bytes)).convert("RGBA")
                pw = max(8, x2 - x1)
                ph = max(8, y2 - y1)
                pic_resized = pic.resize((pw, ph))
                img.paste(pic_resized, (x1, y1), pic_resized)
                draw.rectangle([x1, y1, x2, y2], outline=(203, 213, 225), width=1)
                continue
            except Exception:
                pass

        fill_rgb = _hex_to_rgb(sh.get("fill_hex"))
        if stype == "chart":
            fill_rgb = fill_rgb or (239, 246, 255)
            draw.rectangle([x1, y1, x2, y2], fill=fill_rgb, outline=(59, 130, 246), width=2)
        elif stype == "table":
            fill_rgb = fill_rgb or (255, 255, 255)
            draw.rectangle([x1, y1, x2, y2], fill=fill_rgb, outline=(148, 163, 184), width=2)
        elif fill_rgb is not None:
            draw.rectangle([x1, y1, x2, y2], fill=fill_rgb, outline=(203, 213, 225), width=1)
        elif sh.get("text"):
            draw.rectangle([x1, y1, x2, y2], outline=(226, 232, 240), width=1)

        label_text = sh.get("text") or ""
        if stype == "chart":
            ch_info = sh.get("chart") or {}
            label_text = f"[Chart: {ch_info.get('chart_type', 'chart')}] {ch_info.get('title', '')}".strip()
        elif stype == "table":
            tb = sh.get("table") or {}
            preview_rows = [" | ".join(r[:4]) for r in (tb.get("rows_preview") or [])[:4]]
            label_text = "\n".join(preview_rows) or f"[Table {tb.get('rows', 0)}x{tb.get('cols', 0)}]"

        if label_text:
            font_sizes = sh.get("font_sizes_pt") or []
            max_pt = max(font_sizes) if font_sizes else 14.0
            px_size = max(11, min(30, int(round(max_pt * 0.85))))
            font = _load_font(px_size)
            text_rgb = _hex_to_rgb((sh.get("text_colors") or [None])[0]) or (30, 41, 59)
            if fill_rgb and sum(fill_rgb) < 300 and text_rgb == (30, 41, 59):
                text_rgb = (248, 250, 252)
            cy = y1 + 6
            for line in _wrap_text(draw, label_text, font, max(24, (x2 - x1) - 12))[:10]:
                if cy + px_size > y2:
                    break
                draw.text((x1 + 6, cy), line, fill=text_rgb, font=font)
                cy += px_size + 4

    badge_font = _load_font(12)
    draw.rectangle([canvas_w - 82, canvas_h - 24, canvas_w - 6, canvas_h - 6], fill=(17, 19, 23))
    draw.text(
        (canvas_w - 76, canvas_h - 21),
        f"Slide {slide_info['slide']}",
        fill=(243, 244, 246),
        font=badge_font,
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG")
    return {
        "slide": slide_info["slide"],
        "filename": out_path.name,
        "path": str(out_path),
        "mime_type": "image/png",
        "width": canvas_w,
        "height": canvas_h,
        "renderer": "pillow",
    }


def _build_python_repr(info: dict[str, Any]) -> str:
    lines = [
        "# Programmatic PPTX Inspection (Presentation)",
        (
            "prs_meta = "
            + repr(
                {
                    "slide_count": info["slide_count"],
                    "width_in": info["slide_width_in"],
                    "height_in": info["slide_height_in"],
                    "aspect_ratio": info["aspect_ratio"],
                    "fonts": info["fonts"],
                    "media_count": info["media_count"],
                    "charts_count": info["charts_count"],
                    "tables_count": info["tables_count"],
                }
            )
        ),
    ]
    for s in info["slides"]:
        shape_summaries = []
        for sh in s["shapes"]:
            entry: dict[str, Any] = {
                "type": sh["type"],
                "pos": (sh["left_in"], sh["top_in"], sh["width_in"], sh["height_in"]),
            }
            if sh.get("geom"):
                entry["geom"] = sh["geom"]
            if sh.get("placeholder"):
                entry["ph"] = sh["placeholder"]
            if sh.get("fill_hex"):
                entry["fill"] = sh["fill_hex"]
            if sh.get("fonts"):
                entry["fonts"] = sh["fonts"]
            if sh.get("font_sizes_pt"):
                entry["sizes_pt"] = sh["font_sizes_pt"]
            if sh.get("text_colors"):
                entry["text_colors"] = sh["text_colors"]
            if sh.get("text"):
                entry["text"] = sh["text"][:1500]
            if sh.get("media_path"):
                entry["media"] = sh["media_path"]
            if sh.get("table"):
                entry["table"] = sh["table"]
            if sh.get("chart"):
                entry["chart"] = sh["chart"]
            shape_summaries.append(entry)
        slide_dict: dict[str, Any] = {
            "title": s.get("title", ""),
        }
        if s.get("background_hex"):
            slide_dict["background"] = s["background_hex"]
        if s.get("notes"):
            slide_dict["notes"] = s["notes"][:600]
        slide_dict["shapes"] = shape_summaries
        slide_dict["qa_warnings"] = s.get("qa_warnings", [])
        lines.append(f"slide_{s['slide']} = {repr(slide_dict)}")
    return "\n".join(lines)


def inspect_pptx_file(
    pptx_source: Path | bytes | BytesIO,
    *,
    output_images_dir: Path | None = None,
    file_prefix: str = "slide",
    allow_wireframe_fallback: bool = False,
) -> dict[str, Any]:
    """Parse an OOXML `.pptx` presentation structurally and optionally rasterize slides (LibreOffice only by default)."""
    libre_images: list[dict[str, Any]] = []
    if isinstance(pptx_source, Path) and output_images_dir is not None:
        libre_images = _try_libreoffice_rasterize(pptx_source, output_images_dir, file_prefix)

    with _open_zip(pptx_source) as zf:
        if "ppt/presentation.xml" not in zf.namelist():
            raise ValueError("Invalid .pptx archive: missing ppt/presentation.xml")

        pres_root = ET.fromstring(zf.read("ppt/presentation.xml"))
        pres_rels = _read_rels(zf, "ppt/presentation.xml")

        sld_sz = pres_root.find("p:sldSz", _NS)
        w_emu = int(sld_sz.attrib.get("cx", "12192000")) if sld_sz is not None else 12192000
        h_emu = int(sld_sz.attrib.get("cy", "6858000")) if sld_sz is not None else 6858000
        w_in = round(w_emu / _EMU_PER_INCH, 2)
        h_in = round(h_emu / _EMU_PER_INCH, 2)

        slide_paths: list[str] = []
        for sld_id in pres_root.findall(".//p:sldIdLst/p:sldId", _NS):
            rid = sld_id.attrib.get(_REL_ID_ATTR, "")
            if rid in pres_rels:
                slide_paths.append(pres_rels[rid][1])
        if not slide_paths:
            slide_paths = sorted(n for n in zf.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n))

        all_fonts: set[str] = set()
        media_seen: set[str] = set()
        total_charts = 0
        total_tables = 0
        all_warnings: list[str] = []
        slides_out: list[dict[str, Any]] = []
        rendered_images: list[dict[str, Any]] = []

        for idx, spath in enumerate(slide_paths, 1):
            if spath not in zf.namelist():
                continue
            s_root = ET.fromstring(zf.read(spath))
            s_rels = _read_rels(zf, spath)
            bg_hex = _extract_srgb(s_root.find(".//p:bg", _NS))

            shapes_out: list[dict[str, Any]] = []
            slide_charts: list[dict[str, Any]] = []
            slide_tables: list[dict[str, Any]] = []
            slide_texts: list[str] = []
            slide_title = ""
            notes_text = ""

            for _, (rtype, target) in s_rels.items():
                if rtype.endswith("/notesSlide"):
                    notes_text = _extract_notes_text(zf, target)
                    break

            sp_tree = s_root.find(".//p:cSld/p:spTree", _NS)
            elements = list(sp_tree) if sp_tree is not None else []
            for el in elements:
                tag_local = el.tag.split("}", 1)[-1]
                if tag_local in ("nvGrpSpPr", "grpSpPr"):
                    continue

                if tag_local == "sp":
                    nv = el.find("p:nvSpPr", _NS)
                    cnv = nv.find("p:cNvPr", _NS) if nv is not None else None
                    ph = nv.find("p:nvPr/p:ph", _NS) if nv is not None else None
                    ph_type = ph.attrib.get("type", "") if ph is not None else ""
                    name = cnv.attrib.get("name", "") if cnv is not None else ""
                    sp_pr = el.find("p:spPr", _NS)
                    left, top, width, height = _parse_xfrm(sp_pr.find("a:xfrm", _NS) if sp_pr is not None else None)
                    fill_hex = _extract_srgb(sp_pr.find("a:solidFill", _NS) if sp_pr is not None else None)
                    prst_geom_el = sp_pr.find("a:prstGeom", _NS) if sp_pr is not None else None
                    prst_geom = prst_geom_el.attrib.get("prst", "") if prst_geom_el is not None else ""

                    paras: list[str] = []
                    sp_fonts: set[str] = set()
                    sp_sizes: set[float] = set()
                    sp_text_colors: list[str] = []
                    for p in el.findall(".//p:txBody/a:p", _NS):
                        runs_txt: list[str] = []
                        for r in p.findall("a:r", _NS):
                            rpr = r.find("a:rPr", _NS)
                            if rpr is not None:
                                if rpr.attrib.get("sz"):
                                    try:
                                        sp_sizes.add(round(int(rpr.attrib["sz"]) / 100.0, 1))
                                    except ValueError:
                                        pass
                                latin = rpr.find("a:latin", _NS)
                                if latin is not None and latin.attrib.get("typeface"):
                                    tf = latin.attrib["typeface"]
                                    sp_fonts.add(tf)
                                    all_fonts.add(tf)
                                tc = _extract_srgb(rpr.find("a:solidFill", _NS))
                                if tc and tc not in sp_text_colors:
                                    sp_text_colors.append(tc)
                            t_el = r.find("a:t", _NS)
                            if t_el is not None and t_el.text:
                                runs_txt.append(t_el.text)
                        p_str = "".join(runs_txt).strip()
                        if p_str:
                            paras.append(p_str)

                    txt_joined = "\n".join(paras).strip()
                    if txt_joined:
                        slide_texts.append(txt_joined)
                        if ph_type in ("title", "ctrTitle") and not slide_title:
                            slide_title = paras[0]
                        elif not slide_title and idx >= 1 and sp_sizes and max(sp_sizes) >= 22:
                            slide_title = paras[0]

                    shapes_out.append(
                        {
                            "name": name,
                            "type": "textbox" if txt_joined or ph_type else "shape",
                            "geom": prst_geom,
                            "placeholder": ph_type,
                            "left_in": left,
                            "top_in": top,
                            "width_in": width,
                            "height_in": height,
                            "fill_hex": fill_hex,
                            "text": txt_joined,
                            "fonts": sorted(sp_fonts),
                            "font_sizes_pt": sorted(sp_sizes),
                            "text_colors": sp_text_colors,
                        }
                    )

                elif tag_local == "pic":
                    nv = el.find("p:nvPicPr/p:cNvPr", _NS)
                    name = nv.attrib.get("name", "") if nv is not None else ""
                    sp_pr = el.find("p:spPr", _NS)
                    left, top, width, height = _parse_xfrm(sp_pr.find("a:xfrm", _NS) if sp_pr is not None else None)
                    blip = el.find(".//p:blipFill/a:blip", _NS)
                    rid = blip.attrib.get(_REL_EMBED_ATTR, "") if blip is not None else ""
                    media_path = s_rels[rid][1] if rid in s_rels else ""
                    img_px: tuple[int, int] | None = None
                    if media_path:
                        media_seen.add(media_path)
                        if media_path in zf.namelist():
                            try:
                                with Image.open(BytesIO(zf.read(media_path))) as im:
                                    img_px = (im.width, im.height)
                            except Exception:
                                pass
                    shapes_out.append(
                        {
                            "name": name,
                            "type": "picture",
                            "left_in": left,
                            "top_in": top,
                            "width_in": width,
                            "height_in": height,
                            "media_path": media_path,
                            "image_px": list(img_px) if img_px else None,
                        }
                    )

                elif tag_local == "graphicFrame":
                    nv = el.find("p:nvGraphicFramePr/p:cNvPr", _NS)
                    name = nv.attrib.get("name", "") if nv is not None else ""
                    left, top, width, height = _parse_xfrm(el.find("p:xfrm", _NS))
                    tbl = el.find(".//a:tbl", _NS)
                    chart_ref = el.find(".//c:chart", _NS)
                    if tbl is not None:
                        rows_preview: list[list[str]] = []
                        row_els = tbl.findall("a:tr", _NS)
                        col_count = 0
                        for tr in row_els[:8]:
                            cells = tr.findall("a:tc", _NS)
                            col_count = max(col_count, len(cells))
                            row_vals = [
                                "".join((t.text or "") for t in tc.findall(".//a:t", _NS)).strip()
                                for tc in cells[:8]
                            ]
                            rows_preview.append(row_vals)
                        tb_meta = {
                            "rows": len(row_els),
                            "cols": col_count,
                            "rows_preview": rows_preview,
                        }
                        slide_tables.append(tb_meta)
                        total_tables += 1
                        shapes_out.append(
                            {
                                "name": name,
                                "type": "table",
                                "left_in": left,
                                "top_in": top,
                                "width_in": width,
                                "height_in": height,
                                "table": tb_meta,
                            }
                        )
                    elif chart_ref is not None:
                        rid = chart_ref.attrib.get(_REL_ID_ATTR, "")
                        cpath = s_rels[rid][1] if rid in s_rels else ""
                        ch_info = _extract_chart_info(zf, cpath)
                        slide_charts.append(ch_info)
                        total_charts += 1
                        shapes_out.append(
                            {
                                "name": name,
                                "type": "chart",
                                "left_in": left,
                                "top_in": top,
                                "width_in": width,
                                "height_in": height,
                                "chart": ch_info,
                            }
                        )

            # Geometric & content QA checks
            slide_warnings: list[str] = []
            content_shapes = [
                sh
                for sh in shapes_out
                if (sh.get("text") or sh["type"] in ("picture", "table", "chart"))
                and sh.get("width_in", 0) > 0
                and sh.get("height_in", 0) > 0
            ]
            if not content_shapes:
                slide_warnings.append(f"Slide {idx}: appears empty (no visible text, images, tables, or charts).")
            for sh in content_shapes:
                r_edge = sh["left_in"] + sh["width_in"]
                b_edge = sh["top_in"] + sh["height_in"]
                if sh["left_in"] < -0.1 or sh["top_in"] < -0.1 or r_edge > (w_in + 0.15) or b_edge > (h_in + 0.15):
                    slide_warnings.append(
                        f"Slide {idx}: shape '{sh.get('name') or sh['type']}' extends outside slide bounds ({w_in}x{h_in} in)."
                    )
            for i in range(len(content_shapes)):
                for j in range(i + 1, len(content_shapes)):
                    s1, s2 = content_shapes[i], content_shapes[j]
                    box1 = (s1["left_in"], s1["top_in"], s1["width_in"], s1["height_in"])
                    box2 = (s2["left_in"], s2["top_in"], s2["width_in"], s2["height_in"])
                    ov = _shapes_overlap_ratio(box1, box2)
                    if ov >= 0.2:
                        slide_warnings.append(
                            f"Slide {idx}: overlapping shapes '{s1.get('name') or s1['type']}' and "
                            f"'{s2.get('name') or s2['type']}' ({int(ov * 100)}% area overlap)."
                        )

            all_warnings.extend(slide_warnings)
            slide_rec: dict[str, Any] = {
                "slide": idx,
                "title": slide_title or (slide_texts[0].splitlines()[0] if slide_texts else ""),
                "background_hex": bg_hex,
                "text": "\n\n".join(slide_texts),
                "word_count": len(" ".join(slide_texts).split()),
                "shape_count": len(shapes_out),
                "shapes": shapes_out,
                "charts": slide_charts,
                "tables": slide_tables,
                "notes": notes_text,
                "qa_warnings": slide_warnings,
            }
            slides_out.append(slide_rec)

            if output_images_dir is not None and not libre_images and allow_wireframe_fallback:
                png_path = output_images_dir / f"{file_prefix}_{idx}.png"
                rendered_images.append(
                    _render_slide_thumbnail_pillow(
                        zf=zf,
                        slide_info=slide_rec,
                        slide_w_in=w_in,
                        slide_h_in=h_in,
                        out_path=png_path,
                    )
                )

        if libre_images:
            rendered_images = libre_images

    summary_obj: dict[str, Any] = {
        "slide_count": len(slides_out),
        "slide_width_in": w_in,
        "slide_height_in": h_in,
        "aspect_ratio": _aspect_label(w_in, h_in),
        "fonts": sorted(all_fonts),
        "media_count": len(media_seen),
        "charts_count": total_charts,
        "tables_count": total_tables,
        "qa_warnings": all_warnings,
        "overlap_count": sum(1 for w in all_warnings if "overlapping" in w.lower()),
        "slides": slides_out,
        "rendered_images": rendered_images,
    }
    summary_obj["python_repr"] = _build_python_repr(summary_obj)
    return summary_obj


def _extract_data_images_from_html_chunk(chunk_html: str) -> list[tuple[str, str]]:
    """Extract (mime, base64) pairs, preferring slide-wysiwyg-img over embedded asset thumbs."""
    img_tags = _HTML_IMG_TAG_RE.findall(chunk_html)
    wysiwyg_pairs: list[tuple[str, str]] = []
    all_pairs: list[tuple[str, str]] = []
    for tag in img_tags:
        src_m = _HTML_DATA_SRC_RE.search(tag)
        if not src_m:
            continue
        pair = (src_m.group(1), src_m.group(2))
        all_pairs.append(pair)
        cls_m = _HTML_CLASS_ATTR_RE.search(tag)
        if cls_m and "slide-wysiwyg-img" in cls_m.group(1).split():
            wysiwyg_pairs.append(pair)
    return wysiwyg_pairs if wysiwyg_pairs else all_pairs


def extract_html_embedded_images(
    html_content: bytes | str,
    output_dir: Path,
    *,
    max_images: int = 64,
    min_bytes: int = 32,
) -> list[dict[str, Any]]:
    """Extract embedded data:image/*;base64 slide snapshots from HTML preview files (excluding compare-all duplicates)."""
    text = (
        html_content.decode("utf-8", errors="replace")
        if isinstance(html_content, (bytes, bytearray))
        else str(html_content)
    )
    output_dir.mkdir(parents=True, exist_ok=True)
    extracted: list[dict[str, Any]] = []
    seen_b64: set[str] = set()

    def _add_match(option_name: str, slide_idx: int, mime: str, b64_raw: str) -> None:
        if len(extracted) >= max_images:
            return
        clean_b64 = re.sub(r"\s+", "", b64_raw)
        if not clean_b64 or clean_b64 in seen_b64:
            return
        try:
            raw = base64.b64decode(clean_b64, validate=True)
        except Exception:
            return
        if len(raw) < min_bytes:
            return
        seen_b64.add(clean_b64)
        ext = "webp" if "webp" in mime else ("png" if "png" in mime else "jpg")
        safe_opt = re.sub(r"[^a-zA-Z0-9_-]+", "_", option_name).strip("_") or "preview"
        fname = f"{safe_opt}_slide_{slide_idx}.{ext}"
        target = output_dir / fname
        target.write_bytes(raw)
        extracted.append(
            {
                "option": safe_opt,
                "slide": slide_idx,
                "filename": fname,
                "path": str(target),
                "mime_type": mime.lower(),
                "size_bytes": len(raw),
            }
        )

    sections = _HTML_SECTION_RE.findall(text)
    if sections:
        for opt_id, sec_html in sections:
            if opt_id.strip().lower() == "compare-all":
                continue
            imgs = _extract_data_images_from_html_chunk(sec_html)
            for idx, (mime, b64_raw) in enumerate(imgs, 1):
                _add_match(opt_id, idx, mime, b64_raw)
                if len(extracted) >= max_images:
                    break
            if len(extracted) >= max_images:
                break
    else:
        for idx, (mime, b64_raw) in enumerate(_extract_data_images_from_html_chunk(text), 1):
            _add_match("preview", idx, mime, b64_raw)
            if len(extracted) >= max_images:
                break

    return extracted


def _clean_html_text(raw_html: str) -> str:
    return re.sub(r"\s+", " ", html_lib.unescape(_HTML_TAG_STRIP_RE.sub(" ", raw_html))).strip()


def extract_html_preview_metadata(html_content: bytes | str) -> dict[str, Any]:
    """Extract lightweight option summaries, slide metadata, and Mode 2 Python code from HTML previews without base64 bloat."""
    text = (
        html_content.decode("utf-8", errors="replace")
        if isinstance(html_content, (bytes, bytearray))
        else str(html_content)
    )
    options: list[dict[str, Any]] = []
    for opt_id, sec_html in _HTML_SECTION_RE.findall(text):
        if opt_id.strip().lower() == "compare-all":
            continue
        banner_m = _HTML_BANNER_TITLE_RE.search(sec_html)
        label = _clean_html_text(banner_m.group(1)) if banner_m else opt_id
        summary = _clean_html_text(banner_m.group(2) or "") if banner_m else ""
        slides: list[dict[str, Any]] = []
        for snum_str, card_html in _HTML_SLIDE_CARD_RE.findall(sec_html):
            title_m = re.search(
                r'class=["\'][^"\']*slide-title-lbl[^"\']*["\'][^>]*>(.*?)</span>',
                card_html,
                re.IGNORECASE | re.DOTALL,
            )
            badge_matches = re.findall(
                r'class=["\'][^"\']*mode-badge[^"\']*["\'][^>]*>(.*?)</span>',
                card_html,
                re.IGNORECASE | re.DOTALL,
            )
            detail_m = re.search(
                r'class=["\'][^"\']*layout-detail-lbl[^"\']*["\'][^>]*>(.*?)</span>',
                card_html,
                re.IGNORECASE | re.DOTALL,
            )
            code_m = _HTML_CODE_DRAWER_RE.search(card_html)
            slide_entry: dict[str, Any] = {
                "slide": int(snum_str),
                "title": _clean_html_text(title_m.group(1)) if title_m else "",
                "badges": [_clean_html_text(b) for b in badge_matches if _clean_html_text(b)],
            }
            if detail_m:
                detail_txt = _clean_html_text(detail_m.group(1))
                if detail_txt:
                    slide_entry["layout_detail"] = detail_txt
            if code_m:
                slide_entry["custom_code"] = html_lib.unescape(code_m.group(1)).strip()
            slides.append(slide_entry)
        options.append(
            {
                "option_id": opt_id,
                "label": label,
                "summary": summary,
                "slides": slides,
            }
        )
    return {"options": options}

