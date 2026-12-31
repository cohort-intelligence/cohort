# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools", "pillow"]
# ///

from __future__ import annotations

import argparse
import json
import math
import os
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageOps


REPO_ROOT = Path(__file__).resolve().parents[3]
BRAND_ROOT = Path(__file__).resolve().parent
DIRECTORY = BRAND_ROOT / "identity"
APP_DIRECTORY = REPO_ROOT / "resources" / "branding"
DEFAULT_FONT_ROOT = BRAND_ROOT / "fonts"
REQUIRED_FONTS = ("Outfit-Regular.ttf", "Outfit-Bold.ttf", "DMMono-Regular.ttf")
SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG_NS)
C_CENTER = (282, 256)
C_OUTER = 244
C_INNER = 152
C_BOUNDS = (38, 12, 475, 500)
C_JOINT = ((18, 206), (140, 288))
C_JOINT_PATH = "M %d %d L %d %d" % (*C_JOINT[0], *C_JOINT[1])
C_JOINT_WIDTH = 24


def optical_joint_width(size: int) -> float:
    # Keep at least 1.5 pixels of clearance at the rendered glyph size.
    return max(C_JOINT_WIDTH, 1.5 * 512 / size)


def point(radius: float, angle: float) -> tuple[float, float]:
    radians = math.radians(angle)
    return C_CENTER[0] + radius * math.cos(radians), C_CENTER[1] + radius * math.sin(radians)


def c_path() -> str:
    outer_start, outer_end = point(C_OUTER, 38), point(C_OUTER, 322)
    inner_start, inner_end = point(C_INNER, 38), point(C_INNER, 322)
    return (
        f"M {outer_start[0]:.6f} {outer_start[1]:.6f} "
        f"A {C_OUTER} {C_OUTER} 0 1 1 {outer_end[0]:.6f} {outer_end[1]:.6f} "
        f"L {inner_end[0]:.6f} {inner_end[1]:.6f} "
        f"A {C_INNER} {C_INNER} 0 1 0 {inner_start[0]:.6f} {inner_start[1]:.6f} Z"
    )


def c_mask(size: int, optical: bool = False) -> Image.Image:
    supersampling = 8 if size <= 64 else 3
    scale = size * supersampling / 512
    gap = optical_joint_width(size) if optical else C_JOINT_WIDTH
    outer = [point(C_OUTER, 38 + 284 * index / 256) for index in range(257)]
    inner = [point(C_INNER, 322 - 284 * index / 256) for index in range(257)]
    mask = Image.new("L", (size * supersampling, size * supersampling), 0)
    draw = ImageDraw.Draw(mask)
    draw.polygon([(center_x * scale, center_y * scale) for center_x, center_y in outer + inner], fill=255)
    draw.line([(x * scale, y * scale) for x, y in C_JOINT], fill=0, width=math.ceil(gap * scale))
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def colored(mask: Image.Image, color: str) -> Image.Image:
    image = Image.new("RGBA", mask.size, color)
    image.putalpha(mask)
    return image


def resolve_font(font_root: Path, filename: str) -> Path:
    path = font_root / filename
    if not path.is_file():
        expected = ", ".join(REQUIRED_FONTS)
        raise FileNotFoundError(
            f"Missing brand font {filename} in {font_root}. "
            f"Place {expected} in {DEFAULT_FONT_ROOT} or pass --font-dir / COHORT_BRAND_FONT_DIR."
        )
    return path


def font(font_root: Path, size: int, role: str = "display") -> ImageFont.FreeTypeFont:
    filename = "DMMono-Regular.ttf" if role == "mono" else "Outfit-Bold.ttf"
    return ImageFont.truetype(str(resolve_font(font_root, filename)), size)


def wordmark_geometry(font_root: Path) -> dict[str, Any]:
    with TTFont(resolve_font(font_root, "Outfit-Regular.ttf")) as source:
        glyph_set = source.getGlyphSet()
        character_map = source.getBestCmap()
        glyphs = []
        for letter in "ohort":
            glyph = glyph_set[character_map[ord(letter)]]
            bounds_pen = BoundsPen(glyph_set)
            glyph.draw(bounds_pen)
            path_pen = SVGPathPen(glyph_set)
            glyph.draw(path_pen)
            glyphs.append({"letter": letter, "bounds": bounds_pen.bounds, "path": path_pen.getCommands()})
        o_bounds = glyphs[0]["bounds"]
        scale = 512 / (o_bounds[3] - o_bounds[1])
        baseline = 96 + max(glyph["bounds"][3] for glyph in glyphs) * scale
        c_scale = 512 / (C_BOUNDS[3] - C_BOUNDS[1])
        c_x = 96 - C_BOUNDS[0] * c_scale
        c_y = baseline - o_bounds[3] * scale - C_BOUNDS[1] * c_scale
        cursor = c_x + C_BOUNDS[2] * c_scale
        for index, glyph in enumerate(glyphs):
            gap = 42 if index == 0 else 34 if glyph["letter"] in "oh" else 28
            left = cursor + gap
            glyph["x"] = left - glyph["bounds"][0] * scale
            cursor = left + (glyph["bounds"][2] - glyph["bounds"][0]) * scale
        return {
            "width": math.ceil(cursor + 96),
            "height": math.ceil(baseline - min(glyph["bounds"][1] for glyph in glyphs) * scale + 96),
            "baseline": baseline,
            "scale": scale,
            "fontSize": source["head"].unitsPerEm * scale,
            "cTransform": (c_scale, c_x, c_y),
            "glyphs": glyphs,
        }


def wordmark_mask(layout: dict[str, Any], font_root: Path) -> Image.Image:
    supersampling = 3
    mask = Image.new("L", (layout["width"] * supersampling, layout["height"] * supersampling), 0)
    c_scale, offset_x, offset_y = layout["cTransform"]
    prefix = c_mask(round(512 * c_scale * supersampling))
    mask.paste(prefix, (round(offset_x * supersampling), round(offset_y * supersampling)))
    draw = ImageDraw.Draw(mask)
    glyph_font = ImageFont.truetype(
        str(resolve_font(font_root, "Outfit-Regular.ttf")),
        round(layout["fontSize"] * supersampling),
    )
    for glyph in layout["glyphs"]:
        draw.text((glyph["x"] * supersampling, layout["baseline"] * supersampling), glyph["letter"], font=glyph_font, anchor="ls", fill=255)
    return mask.resize((layout["width"], layout["height"]), Image.Resampling.LANCZOS)


def svg_root(width: int, height: int) -> ET.Element:
    root = ET.Element(f"{{{SVG_NS}}}svg", {"viewBox": f"0 0 {width} {height}", "width": str(width), "height": str(height), "role": "img"})
    ET.SubElement(root, f"{{{SVG_NS}}}title").text = "cohort - shared Open C identity"
    return root


def add_c(root: ET.Element, color: str, transform: str = "", joint_width: int = C_JOINT_WIDTH) -> None:
    definitions = ET.SubElement(root, f"{{{SVG_NS}}}defs")
    mask = ET.SubElement(definitions, f"{{{SVG_NS}}}mask", {"id": "c-joint", "maskUnits": "userSpaceOnUse", "x": "0", "y": "0", "width": "512", "height": "512"})
    ET.SubElement(mask, f"{{{SVG_NS}}}rect", {"width": "512", "height": "512", "fill": "white"})
    ET.SubElement(mask, f"{{{SVG_NS}}}path", {"data-role": "c-joint", "d": C_JOINT_PATH, "fill": "none", "stroke": "black", "stroke-width": str(joint_width), "stroke-linecap": "round"})
    group = ET.SubElement(root, f"{{{SVG_NS}}}g", {"data-letter": "c", "transform": transform})
    ET.SubElement(group, f"{{{SVG_NS}}}path", {"data-role": "c-body", "d": c_path(), "fill": color, "mask": "url(#c-joint)"})


def write_svg(path: Path, color: str, layout: dict[str, Any] | None = None, joint_width: int = C_JOINT_WIDTH) -> None:
    root = svg_root(layout["width"], layout["height"]) if layout else svg_root(512, 512)
    if layout:
        c_scale, offset_x, offset_y = layout["cTransform"]
        add_c(root, color, f"translate({offset_x:.9f} {offset_y:.9f}) scale({c_scale:.9f})", joint_width)
        for glyph in layout["glyphs"]:
            ET.SubElement(root, f"{{{SVG_NS}}}path", {
                "data-letter": glyph["letter"], "d": glyph["path"], "fill": color,
                "transform": f"translate({glyph['x']:.9f} {layout['baseline']:.9f}) scale({layout['scale']:.9f} {-layout['scale']:.9f})",
            })
    else:
        add_c(root, color, joint_width=joint_width)
    ET.indent(root)
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)


def app_icon(mask: Image.Image, inverse: bool = False) -> Image.Image:
    alpha = Image.new("L", (1024, 1024), 0)
    ImageDraw.Draw(alpha).rounded_rectangle((28, 28, 995, 995), radius=215, fill=255)
    image = colored(alpha, "white" if inverse else "black")
    ink = Image.new("L", (1024, 1024), 0)
    ink.paste(mask.resize((652, 652), Image.Resampling.LANCZOS), (186, 186))
    image.alpha_composite(colored(ImageChops.multiply(ink, alpha), "black" if inverse else "white"))
    image.putalpha(alpha)
    return image


def preview(font_root: Path) -> None:
    canvas = Image.new("RGB", (1800, 1200), "white")
    draw = ImageDraw.Draw(canvas)
    draw.text((72, 42), "COHORT / SHARED C IDENTITY", font=font(font_root, 22, "mono"), fill="#626262")
    draw.text((66, 94), "One shape. One name.", font=font(font_root, 68), fill="black")
    draw.line((72, 198, 1728, 198), fill="#D6D6D6", width=2)
    draw.text((96, 238), "THE SYMBOL", font=font(font_root, 19, "mono"), fill="#626262")
    with Image.open(DIRECTORY / "logo.png") as source:
        icon = source.resize((380, 380), Image.Resampling.LANCZOS)
        canvas.paste(icon, (106, 304), icon)
    draw.line((560, 238, 560, 736), fill="#D6D6D6", width=2)
    draw.text((634, 238), "THE SAME C, INSIDE THE WORDMARK", font=font(font_root, 19, "mono"), fill="#626262")
    with Image.open(DIRECTORY / "wordmark.png") as source:
        mark = ImageOps.contain(source, (1050, 392), Image.Resampling.LANCZOS)
        canvas.paste(mark, (634, 326 + (300 - mark.height) // 2), mark)
    draw.text((96, 750), "NATIVE SIZE", font=font(font_root, 18, "mono"), fill="#626262")
    for size, left in ((16, 300), (32, 500), (64, 720)):
        with Image.open(DIRECTORY / f"icon-{size}.png") as source:
            canvas.paste(source, (left, 756 + (64 - size) // 2), source)
        draw.text((left + size + 22, 774), f"{size}px", font=font(font_root, 18, "mono"), fill="#626262")
    draw.rectangle((0, 872, 1799, 1127), fill="black")
    with Image.open(DIRECTORY / "logo-inverse.png") as source:
        icon = source.resize((190, 190), Image.Resampling.LANCZOS)
        canvas.paste(icon, (197, 906), icon)
    with Image.open(DIRECTORY / "wordmark-inverse.png") as source:
        mark = ImageOps.contain(source, (1050, 240), Image.Resampling.LANCZOS)
        canvas.paste(mark, (634, 880 + (240 - mark.height) // 2), mark)
    draw.text((72, 1158), "SHARED VECTOR MASTER / MONOCHROME / OPTICALLY ADJUSTED SMALL SIZES", font=font(font_root, 17, "mono"), fill="#626262")
    canvas.save(DIRECTORY / "preview.png")


def component_count(mask: Image.Image) -> int:
    remaining = {(center_x, center_y) for center_y in range(mask.height) for center_x in range(mask.width) if mask.getpixel((center_x, center_y)) >= 128}
    count = 0
    while remaining:
        pending = [remaining.pop()]
        count += 1
        while pending:
            center_x, center_y = pending.pop()
            for delta_x, delta_y in ((-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)):
                neighbor = center_x + delta_x, center_y + delta_y
                if neighbor in remaining:
                    remaining.remove(neighbor)
                    pending.append(neighbor)
    return count


def verify() -> None:
    for suffix in ("", "-inverse"):
        logo = ET.parse(DIRECTORY / f"logo{suffix}.svg").getroot()
        wordmark = ET.parse(DIRECTORY / f"wordmark{suffix}.svg").getroot()
        for role in ("c-body", "c-joint"):
            if logo.find(f".//*[@data-role='{role}']").get("d") != wordmark.find(f".//*[@data-role='{role}']").get("d"):
                raise AssertionError("The icon and initial letter must use the exact same C paths.")
        if "".join(node.get("data-letter", "") for node in wordmark.iter()) != "cohort":
            raise AssertionError("The outlined wordmark must spell cohort.")
        if any(node.tag in (f"{{{SVG_NS}}}image", f"{{{SVG_NS}}}text") for node in wordmark.iter()):
            raise AssertionError("The SVG must contain actual outlines, not a bitmap or live font dependency.")
    for size in (16, 32, 64):
        with Image.open(DIRECTORY / f"icon-{size}.png") as image:
            alpha = image.getchannel("A")
            if image.size != (size, size) or component_count(alpha) != 2:
                raise AssertionError(f"The shared C joint must remain open and separate two clean strokes at {size}px.")
    for filename in ("app-icon.png", "app-icon-inverse.png"):
        with Image.open(DIRECTORY / filename) as image:
            if any(image.getchannel("A").getpixel(position) for position in ((0, 0), (0, 1023), (1023, 0), (1023, 1023))):
                raise AssertionError("Application corners must remain transparent.")
    for stem in ("logo", "wordmark"):
        with Image.open(DIRECTORY / f"{stem}.png") as positive, Image.open(DIRECTORY / f"{stem}-inverse.png") as negative:
            if ImageChops.difference(positive.getchannel("A"), negative.getchannel("A")).getbbox():
                raise AssertionError("Positive and negative assets must share identical geometry.")
    print("VERIFIED: exact shared C paths, outlined cohort, two clean strokes at16/32/64px, identical inverse geometry, rounded app clipping", flush=True)


def build(font_root: Path) -> None:
    DIRECTORY.mkdir(exist_ok=True)
    layout = wordmark_geometry(font_root)
    logo = c_mask(1024)
    wordmark = wordmark_mask(layout, font_root)
    for suffix, color in (("", "black"), ("-inverse", "white")):
        colored(logo, color).save(DIRECTORY / f"logo{suffix}.png")
        colored(wordmark, color).save(DIRECTORY / f"wordmark{suffix}.png")
        write_svg(DIRECTORY / f"logo{suffix}.svg", color)
        write_svg(DIRECTORY / f"wordmark{suffix}.svg", color, layout)
    for size in (16, 32, 64):
        native = c_mask(size, optical=True)
        colored(native, "black").save(DIRECTORY / f"icon-{size}.png")
        colored(native, "white").save(DIRECTORY / f"icon-{size}-inverse.png")
    app_icon(logo).save(DIRECTORY / "app-icon.png")
    app_icon(logo, inverse=True).save(DIRECTORY / "app-icon-inverse.png")
    (DIRECTORY / "geometry.json").write_text(json.dumps({
        "source": "Shared parametric Open C; remaining letters outlined from Outfit Regular; no cloud calls",
        "font": "Outfit Regular / SIL Open Font License 1.1 / https://github.com/Outfitio/Outfit-Fonts",
        "cPath": c_path(), "cJointPath": C_JOINT_PATH, "cJointWidth": C_JOINT_WIDTH,
        "opticalJointWidths": {str(size): round(optical_joint_width(size)) for size in (16, 32, 64)}, "wordmark": layout,
    }, indent=2) + "\n", encoding="utf-8")
    preview(font_root)
    verify()


def native_app_icon(size: int, tile_alpha: Image.Image) -> Image.Image:
    alpha = tile_alpha.resize((size, size), Image.Resampling.LANCZOS)
    image = colored(alpha, "black")
    glyph_size = round(size * 652 / 1024)
    ink = Image.new("L", (size, size), 0)
    inset = (size - glyph_size) // 2
    ink.paste(c_mask(glyph_size, optical=True), (inset, inset))
    image.alpha_composite(colored(ImageChops.multiply(ink, alpha), "white"))
    image.putalpha(alpha)
    return image


def export_application(font_root: Path) -> None:
    APP_DIRECTORY.mkdir(parents=True, exist_ok=True)
    icon = app_icon(c_mask(1024))
    icon.save(APP_DIRECTORY / "icon.png")
    sizes = (16, 20, 24, 32, 40, 48, 64, 128, 256)
    frames = [native_app_icon(size, icon.getchannel("A")) for size in sizes]
    icon.save(APP_DIRECTORY / "icon.icns", format="ICNS", append_images=frames)
    icon.save(APP_DIRECTORY / "icon.ico", format="ICO", sizes=[(size, size) for size in sizes], append_images=frames)
    for size, suffix in ((16, ""), (32, "@2x")):
        colored(c_mask(size, optical=True), "black").save(APP_DIRECTORY / f"trayTemplate{suffix}.png")
        native_app_icon(size, icon.getchannel("A")).save(APP_DIRECTORY / f"tray{suffix}.png")
    layout = wordmark_geometry(font_root)
    write_svg(APP_DIRECTORY / "logo.svg", "black")
    write_svg(APP_DIRECTORY / "wordmark.svg", "black", layout)
    write_svg(APP_DIRECTORY / "wordmark-ui.svg", "black", layout, joint_width=36)


def verify_application() -> None:
    for stem in ("logo", "wordmark"):
        if (APP_DIRECTORY / f"{stem}.svg").read_bytes() != (DIRECTORY / f"{stem}.svg").read_bytes():
            raise AssertionError("Application SVGs must match the approved identity exactly.")
    wordmark = ET.parse(APP_DIRECTORY / "wordmark.svg").getroot()
    optical = ET.parse(APP_DIRECTORY / "wordmark-ui.svg").getroot()
    if [node.get("d") for node in wordmark.iter() if node.get("d")] != [node.get("d") for node in optical.iter() if node.get("d")]:
        raise AssertionError("The UI wordmark must preserve every approved outline and joint path.")
    if optical.find(".//*[@data-role='c-joint']").get("stroke-width") != "36":
        raise AssertionError("The compact UI wordmark needs its optical joint width.")
    with Image.open(APP_DIRECTORY / "icon.ico") as icon:
        sizes = (16, 20, 24, 32, 40, 48, 64, 128, 256)
        if icon.ico.sizes() != {(size, size) for size in sizes}:
            raise AssertionError("Windows ICO must include every native icon size.")
        for size in sizes:
            frame = icon.ico.getimage((size, size)).convert("RGBA")
            foreground = ImageChops.multiply(frame.convert("L"), frame.getchannel("A"))
            if component_count(foreground) != 2:
                raise AssertionError(f"Windows ICO must preserve the open joint at {size}px.")
    for extension in ("png", "icns"):
        with Image.open(APP_DIRECTORY / f"icon.{extension}") as icon:
            icon.load()
            if icon.size != (1024, 1024) or icon.convert("RGBA").getpixel((0, 0))[3] != 0:
                raise AssertionError("Application icons need full resolution and transparent corners.")
            if extension == "icns":
                small = icon.icns.getimage((16, 16, 2)).convert("RGBA")
                with Image.open(APP_DIRECTORY / "tray@2x.png") as tray:
                    if small.tobytes() != tray.convert("RGBA").tobytes():
                        raise AssertionError("The 32px macOS icon must use the optically adjusted tray geometry.")
    for stem in ("tray", "trayTemplate"):
        for size, suffix in ((16, ""), (32, "@2x")):
            with Image.open(APP_DIRECTORY / f"{stem}{suffix}.png") as image:
                image.load()
                foreground = image.getchannel("A") if stem == "trayTemplate" else ImageChops.multiply(image.convert("L"), image.getchannel("A"))
                if image.size != (size, size) or component_count(foreground) != 2:
                    raise AssertionError(f"Native tray icons must preserve the open joint at {size}px.")
    print("VERIFIED: production SVGs match, native ICO frames preserve the joint, ICNS/PNG1024, native tray1x/2x", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Draw the shared Open C icon and matching cohort wordmark.")
    parser.add_argument("--verify", action="store_true", help="Validate saved assets without rebuilding.")
    parser.add_argument("--export-app", action="store_true", help="Export or verify the approved application assets.")
    parser.add_argument(
        "--font-dir",
        type=Path,
        default=Path(os.environ.get("COHORT_BRAND_FONT_DIR", str(DEFAULT_FONT_ROOT))),
        help="Directory containing Outfit-Regular.ttf, Outfit-Bold.ttf, and DMMono-Regular.ttf.",
    )
    arguments = parser.parse_args()
    font_root = arguments.font_dir.resolve()
    if arguments.verify:
        verify()
        if arguments.export_app:
            verify_application()
    else:
        build(font_root)
        if arguments.export_app:
            export_application(font_root)
            verify_application()


if __name__ == "__main__":
    main()