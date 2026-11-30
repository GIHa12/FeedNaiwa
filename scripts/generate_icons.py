#!/usr/bin/env python3
"""
Generate crisp multi-size Naiwa (奶蛙) app icons using Python Pillow (PIL).

Uses the authentic transparent Naiwa Hub portrait at `assets/naiwahub/avatar.png`
when present (centered with slight padding for Windows tray & context menu), and
falls back to a procedural glossy yellow chubby Naiwa renderer if missing.

Outputs:
  - assets/icon.png (256x256 RGBA)
  - assets/icon.ico (multi-size: 16, 32, 48, 64, 128, 256)
"""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter


CANVAS = 1024


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def smooth_closed_curve(control_pts: list[tuple[float, float]], steps_per_seg: int = 20) -> list[tuple[float, float]]:
    """Generate a smooth closed Catmull-Rom spline through control points."""
    n = len(control_pts)
    result: list[tuple[float, float]] = []
    for i in range(n):
        p0 = control_pts[(i - 1) % n]
        p1 = control_pts[i]
        p2 = control_pts[(i + 1) % n]
        p3 = control_pts[(i + 2) % n]
        for s in range(steps_per_seg):
            t = s / steps_per_seg
            t2 = t * t
            t3 = t2 * t
            x = 0.5 * (
                (2 * p1[0])
                + (-p0[0] + p2[0]) * t
                + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2
                + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
            )
            y = 0.5 * (
                (2 * p1[1])
                + (-p0[1] + p2[1]) * t
                + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2
                + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
            )
            result.append((x, y))
    return result


def make_radial_gradient(
    size: int,
    center: tuple[float, float],
    radius: float,
    inner_rgba: tuple[int, int, int, int],
    outer_rgba: tuple[int, int, int, int],
    power: float = 1.0,
) -> Image.Image:
    """Create a smooth radial gradient RGBA image via low-res rasterization + bicubic upscale."""
    grid = 256
    scale = grid / size
    cx = center[0] * scale
    cy = center[1] * scale
    rad = max(1.0, radius * scale)
    img = Image.new("RGBA", (grid, grid))
    px = img.load()
    ir, ig, ib, ia = inner_rgba
    or_, og, ob, oa = outer_rgba

    for y in range(grid):
        dy = y - cy
        dy2 = dy * dy
        for x in range(grid):
            dx = x - cx
            dist = math.sqrt(dx * dx + dy2) / rad
            t = min(1.0, max(0.0, dist))
            if power != 1.0:
                t = t ** power
            px[x, y] = (
                int(lerp(ir, or_, t)),
                int(lerp(ig, og, t)),
                int(lerp(ib, ob, t)),
                int(lerp(ia, oa, t)),
            )

    return img.resize((size, size), Image.Resampling.BICUBIC)


def composite_masked(base: Image.Image, layer: Image.Image, mask: Image.Image) -> Image.Image:
    """Alpha-composite `layer` onto `base`, clipped by single-channel `mask`."""
    clipped = layer.copy()
    alpha = ImageChops.multiply(clipped.getchannel("A"), mask)
    clipped.putalpha(alpha)
    return Image.alpha_composite(base, clipped)


def add_inner_edge_shading(
    canvas: Image.Image,
    mask: Image.Image,
    color: tuple[int, int, int],
    offset: tuple[int, int],
    blur_radius: float,
    opacity: float,
) -> Image.Image:
    """Create subtle inner shading/rim inside `mask`."""
    shifted = ImageChops.offset(mask, offset[0], offset[1])
    inv_shifted = ImageChops.invert(shifted)
    blurred = inv_shifted.filter(ImageFilter.GaussianBlur(blur_radius))
    inner = ImageChops.multiply(mask, blurred)
    inner = inner.point(lambda v: int(v * opacity))
    shade = Image.new("RGBA", canvas.size, (color[0], color[1], color[2], 255))
    shade.putalpha(inner)
    return Image.alpha_composite(canvas, shade)


def add_outer_outline(
    canvas: Image.Image,
    mask: Image.Image,
    color: tuple[int, int, int, int],
    thickness: int,
) -> Image.Image:
    """Draw a clean soft contour behind the silhouette for readability on any wallpaper."""
    dilated = mask.filter(ImageFilter.MaxFilter(thickness * 2 + 1))
    dilated = dilated.filter(ImageFilter.GaussianBlur(2.0))
    outline = Image.new("RGBA", canvas.size, (color[0], color[1], color[2], 255))
    alpha = dilated.point(lambda v: int(v * (color[3] / 255.0)))
    outline.putalpha(alpha)
    return Image.alpha_composite(outline, canvas)


def draw_rotated_ellipse(
    size: int,
    center: tuple[float, float],
    rx: float,
    ry: float,
    angle_deg: float,
    fill: tuple[int, int, int, int],
    blur: float = 0.0,
) -> Image.Image:
    """Render a rotated ellipse via an L-mode alpha mask (prevents black-fringe artifacts)."""
    r, g, b, a = fill
    pad = int(max(rx, ry) * 2 + blur * 4 + 24)
    box_size = pad * 2
    sub_mask = Image.new("L", (box_size, box_size), 0)
    d = ImageDraw.Draw(sub_mask)
    d.ellipse((pad - rx, pad - ry, pad + rx, pad + ry), fill=255)
    if angle_deg != 0:
        sub_mask = sub_mask.rotate(-angle_deg, resample=Image.Resampling.BICUBIC, expand=False)
    if blur > 0:
        sub_mask = sub_mask.filter(ImageFilter.GaussianBlur(blur))
    if a < 255:
        scale = a / 255.0
        sub_mask = sub_mask.point(lambda v: int(v * scale))

    full_mask = Image.new("L", (size, size), 0)
    ox = int(center[0] - pad)
    oy = int(center[1] - pad)
    full_mask.paste(sub_mask, (ox, oy))

    layer = Image.new("RGBA", (size, size), (r, g, b, 255))
    layer.putalpha(full_mask)
    return layer


def build_naiwa_icon() -> Image.Image:
    s = CANVAS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))

    # 1. Soft grounding shadow under feet
    shadow_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow_layer)
    sd.ellipse((230, 885, 794, 965), fill=(80, 42, 8, 55))
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(24))
    img = Image.alpha_composite(img, shadow_layer)

    # 2. Cute stubby feet (behind lower belly)
    feet_mask = Image.new("L", (s, s), 0)
    fd = ImageDraw.Draw(feet_mask)
    # Left leg & paw
    fd.rounded_rectangle((318, 760, 442, 912), radius=58, fill=255)
    fd.ellipse((276, 845, 455, 938), fill=255)
    # Right leg & paw
    fd.rounded_rectangle((582, 760, 706, 912), radius=58, fill=255)
    fd.ellipse((569, 845, 748, 938), fill=255)

    feet_grad = make_radial_gradient(
        s,
        center=(460, 790),
        radius=260,
        inner_rgba=(245, 165, 22, 255),
        outer_rgba=(186, 96, 18, 255),
        power=1.1,
    )
    img = composite_masked(img, feet_grad, feet_mask)

    # Little brownish-amber paw tips on feet
    paw_tips = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ptd = ImageDraw.Draw(paw_tips)
    ptd.ellipse((276, 868, 412, 938), fill=(138, 72, 26, 220))
    ptd.ellipse((612, 868, 748, 938), fill=(138, 72, 26, 220))
    paw_tips = paw_tips.filter(ImageFilter.GaussianBlur(6))
    img = composite_masked(img, paw_tips, feet_mask)

    # 3. Main organic pear-shaped chubby Naiwa body (smooth Catmull-Rom silhouette)
    # Narrower rounded dome head -> plump chubby cheeks -> big round pear belly
    body_ctrl = [
        (512, 74),   # crown of head
        (652, 108),  # upper right forehead
        (728, 224),  # right cheek
        (778, 372),  # right shoulder transition
        (856, 540),  # right belly widest upper
        (842, 708),  # right belly widest lower
        (724, 836),  # right bottom curve
        (512, 874),  # bottom center
        (300, 836),  # left bottom curve
        (182, 708),  # left belly widest lower
        (168, 540),  # left belly widest upper
        (246, 372),  # left shoulder transition
        (296, 224),  # left cheek
        (372, 108),  # upper left forehead
    ]
    body_poly = smooth_closed_curve(body_ctrl, steps_per_seg=24)

    body_mask = Image.new("L", (s, s), 0)
    bd = ImageDraw.Draw(body_mask)
    bd.polygon(body_poly, fill=255)

    # Golden yellow 3D spherical/pear base shading
    body_grad = make_radial_gradient(
        s,
        center=(425, 290),
        radius=610,
        inner_rgba=(255, 226, 72, 255),
        outer_rgba=(236, 134, 12, 255),
        power=1.25,
    )
    body_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    body_layer = composite_masked(body_layer, body_grad, body_mask)

    # Warm orange lower-right ambient occlusion for plump volume
    body_layer = add_inner_edge_shading(
        body_layer,
        body_mask,
        color=(188, 78, 4),
        offset=(-28, -34),
        blur_radius=46,
        opacity=0.68,
    )

    # Soft bright top-left rim light for glossy vinyl/3D feel
    body_layer = add_inner_edge_shading(
        body_layer,
        body_mask,
        color=(255, 248, 178),
        offset=(18, 24),
        blur_radius=24,
        opacity=0.55,
    )

    # Glossy forehead specular oval
    forehead_gloss = draw_rotated_ellipse(
        s, center=(442, 152), rx=96, ry=34, angle_deg=-15, fill=(255, 254, 224, 155), blur=16
    )
    body_layer = composite_masked(body_layer, forehead_gloss, body_mask)

    img = Image.alpha_composite(img, body_layer)

    # 4. Big soft cream belly patch
    belly_mask = Image.new("L", (s, s), 0)
    bld = ImageDraw.Draw(belly_mask)
    bld.ellipse((282, 466, 742, 838), fill=255)
    belly_mask_soft = belly_mask.filter(ImageFilter.GaussianBlur(5))
    belly_mask_clipped = ImageChops.multiply(belly_mask_soft, body_mask)

    belly_grad = make_radial_gradient(
        s,
        center=(475, 558),
        radius=285,
        inner_rgba=(255, 251, 232, 255),
        outer_rgba=(244, 214, 150, 255),
        power=1.2,
    )
    img = composite_masked(img, belly_grad, belly_mask_clipped)

    # Subtle glossy highlight on upper-left of cream belly
    belly_gloss = draw_rotated_ellipse(
        s, center=(468, 540), rx=96, ry=42, angle_deg=-12, fill=(255, 255, 250, 140), blur=18
    )
    img = composite_masked(img, belly_gloss, belly_mask_clipped)

    # 5. Cute plump yellow arms hugging belly with dark-taupe little paws (signature Naiwa pose!)
    # Left arm (curved inward onto belly)
    left_arm_ctrl = [
        (216, 405),
        (268, 412),
        (292, 505),
        (356, 568),
        (344, 650),
        (232, 636),
        (134, 566),
        (132, 466),
    ]
    left_arm_poly = smooth_closed_curve(left_arm_ctrl, steps_per_seg=18)
    left_arm_mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(left_arm_mask).polygon(left_arm_poly, fill=255)

    # Right arm (curved inward onto belly, slightly higher playful pose)
    right_arm_ctrl = [
        (808, 405),
        (892, 466),
        (890, 566),
        (792, 636),
        (680, 650),
        (668, 568),
        (732, 505),
        (756, 412),
    ]
    right_arm_poly = smooth_closed_curve(right_arm_ctrl, steps_per_seg=18)
    right_arm_mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(right_arm_mask).polygon(right_arm_poly, fill=255)

    arms_mask = ImageChops.lighter(left_arm_mask, right_arm_mask)

    # Soft cast shadow of arms onto the belly for 3D depth
    arm_shadow = ImageChops.offset(arms_mask, 0, 18).filter(ImageFilter.GaussianBlur(18))
    arm_shadow = ImageChops.multiply(arm_shadow, body_mask)
    arm_shadow_layer = Image.new("RGBA", (s, s), (150, 76, 12, 255))
    arm_shadow_layer.putalpha(arm_shadow.point(lambda v: int(v * 0.32)))
    img = Image.alpha_composite(img, arm_shadow_layer)

    arms_grad = make_radial_gradient(
        s,
        center=(450, 440),
        radius=440,
        inner_rgba=(255, 214, 52, 255),
        outer_rgba=(232, 134, 14, 255),
        power=1.1,
    )
    arms_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    arms_layer = composite_masked(arms_layer, arms_grad, arms_mask)
    arms_layer = add_inner_edge_shading(
        arms_layer, arms_mask, color=(184, 82, 8), offset=(-10, -16), blur_radius=20, opacity=0.55
    )
    img = Image.alpha_composite(img, arms_layer)

    # Cute rounded dark warm-taupe paws resting on belly (matching video reference!)
    paws_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    left_paw = draw_rotated_ellipse(s, center=(362, 608), rx=54, ry=42, angle_deg=14, fill=(92, 72, 60, 255))
    right_paw = draw_rotated_ellipse(s, center=(662, 608), rx=54, ry=42, angle_deg=-14, fill=(92, 72, 60, 255))
    paws_layer = Image.alpha_composite(paws_layer, left_paw)
    paws_layer = Image.alpha_composite(paws_layer, right_paw)
    # Soft glossy highlights on paws
    lp_hi = draw_rotated_ellipse(s, center=(352, 594), rx=26, ry=14, angle_deg=10, fill=(145, 118, 102, 150), blur=6)
    rp_hi = draw_rotated_ellipse(s, center=(652, 594), rx=26, ry=14, angle_deg=-10, fill=(145, 118, 102, 150), blur=6)
    paws_layer = Image.alpha_composite(paws_layer, lp_hi)
    paws_layer = Image.alpha_composite(paws_layer, rp_hi)
    img = Image.alpha_composite(img, paws_layer)

    # 6. Rosy cheeks (soft warm coral blush)
    left_blush = draw_rotated_ellipse(
        s, center=(334, 342), rx=54, ry=32, angle_deg=8, fill=(255, 108, 82, 120), blur=18
    )
    right_blush = draw_rotated_ellipse(
        s, center=(690, 342), rx=54, ry=32, angle_deg=-8, fill=(255, 108, 82, 120), blur=18
    )
    img = composite_masked(img, left_blush, body_mask)
    img = composite_masked(img, right_blush, body_mask)

    # 7. Big sparkling expressive eyes
    eye_positions = [(402, 268), (622, 268)]
    for idx, (ex, ey) in enumerate(eye_positions):
        # Soft warm eye socket shading
        socket = draw_rotated_ellipse(
            s, center=(ex, ey + 6), rx=64, ry=72, angle_deg=0, fill=(198, 106, 10, 75), blur=10
        )
        img = Image.alpha_composite(img, socket)

        # Subtle bright white outer sclera rim (tiny hint for extra pop at 16px)
        eye_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        ed = ImageDraw.Draw(eye_layer)
        ed.ellipse((ex - 54, ey - 62, ex + 54, ey + 62), fill=(36, 22, 16, 255))

        # Deep warm iris glow at bottom of eye
        iris_glow = draw_rotated_ellipse(
            s, center=(ex, ey + 26), rx=34, ry=22, angle_deg=0, fill=(116, 62, 28, 175), blur=9
        )
        eye_mask = Image.new("L", (s, s), 0)
        ImageDraw.Draw(eye_mask).ellipse((ex - 54, ey - 62, ex + 54, ey + 62), fill=255)
        eye_layer = composite_masked(eye_layer, iris_glow, eye_mask)

        # Large glossy specular catchlight (upper-left)
        ed2 = ImageDraw.Draw(eye_layer)
        ed2.ellipse((ex - 30, ey - 42, ex + 4, ey - 6), fill=(255, 255, 255, 255))
        # Secondary tiny sparkle (lower-right)
        ed2.ellipse((ex + 12, ey + 14, ex + 30, ey + 32), fill=(255, 255, 255, 230))
        img = Image.alpha_composite(img, eye_layer)

        # Cute playful curved eyebrow above each eye
        brow_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        bd2 = ImageDraw.Draw(brow_layer)
        if idx == 0:
            bd2.arc((ex - 48, ey - 108, ex + 44, ey - 44), start=205, end=335, fill=(112, 54, 14, 235), width=16)
        else:
            bd2.arc((ex - 44, ey - 108, ex + 48, ey - 44), start=205, end=335, fill=(112, 54, 14, 235), width=16)
        img = Image.alpha_composite(img, brow_layer)

    # 8. Happy wide grin (dark maroon mouth interior + crisp white upper teeth + cute pink tongue)
    mouth_mask = Image.new("L", (s, s), 0)
    md = ImageDraw.Draw(mouth_mask)
    # Create a classic joyful D-shaped wide grin with gently curved upper lip
    mouth_ctrl = [
        (386, 356),  # left mouth corner
        (448, 368),  # upper lip left-mid
        (512, 372),  # upper lip center
        (576, 368),  # upper lip right-mid
        (638, 356),  # right mouth corner
        (626, 430),  # lower right curve
        (574, 480),  # lower right-center
        (512, 496),  # chin bottom of grin
        (450, 480),  # lower left-center
        (398, 430),  # lower left curve
    ]
    mouth_poly = smooth_closed_curve(mouth_ctrl, steps_per_seg=18)
    md.polygon(mouth_poly, fill=255)

    # Mouth shadow rim just outside lower lip for 3D depth
    mouth_rim = ImageChops.offset(mouth_mask, 0, 6).filter(ImageFilter.GaussianBlur(6))
    mouth_rim_layer = Image.new("RGBA", (s, s), (175, 82, 10, 255))
    mouth_rim_layer.putalpha(mouth_rim.point(lambda v: int(v * 0.45)))
    img = Image.alpha_composite(img, mouth_rim_layer)

    # Deep mouth interior
    mouth_interior = make_radial_gradient(
        s,
        center=(512, 430),
        radius=160,
        inner_rgba=(115, 28, 30, 255),
        outer_rgba=(58, 12, 16, 255),
        power=1.2,
    )
    mouth_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    mouth_layer = composite_masked(mouth_layer, mouth_interior, mouth_mask)

    # Cute curved pink tongue inside bottom of mouth
    tongue_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    td = ImageDraw.Draw(tongue_layer)
    td.ellipse((426, 424, 598, 534), fill=(255, 112, 126, 255))
    # Glossy highlight on tongue
    tongue_hi = draw_rotated_ellipse(
        s, center=(492, 456), rx=44, ry=16, angle_deg=-8, fill=(255, 182, 190, 175), blur=8
    )
    tongue_layer = Image.alpha_composite(tongue_layer, tongue_hi)
    mouth_layer = composite_masked(mouth_layer, tongue_layer, mouth_mask)

    # Bright rounded upper teeth band
    teeth_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    thd = ImageDraw.Draw(teeth_layer)
    thd.rounded_rectangle((400, 344, 624, 404), radius=24, fill=(255, 252, 245, 255))
    mouth_layer = composite_masked(mouth_layer, teeth_layer, mouth_mask)

    img = Image.alpha_composite(img, mouth_layer)

    # Crisp dark-brown mouth outline & happy corner dimples
    mouth_edge = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    med = ImageDraw.Draw(mouth_edge)
    med.line(mouth_poly + [mouth_poly[0]], fill=(92, 34, 14, 225), width=10, joint="curve")
    img = Image.alpha_composite(img, mouth_edge)

    # 9. Clean subtle warm caramel outline around the full character silhouette
    full_silhouette = ImageChops.lighter(body_mask, ImageChops.lighter(feet_mask, arms_mask))
    img = add_outer_outline(img, full_silhouette, color=(156, 72, 10, 215), thickness=6)

    return img


def build_from_avatar(avatar_path: Path, size: int = 256, padding_ratio: float = 0.055) -> Image.Image:
    """Compose a crisp, centered, slightly padded square RGBA icon from the authentic Naiwa Hub avatar."""
    src = Image.open(avatar_path).convert("RGBA")

    # Trim transparent margins using a small alpha threshold so stray pixels don't skew centering
    alpha = src.getchannel("A")
    tight_mask = alpha.point(lambda v: 255 if v > 8 else 0)
    bbox = tight_mask.getbbox()
    if bbox is None:
        raise ValueError(f"Avatar image is completely transparent: {avatar_path}")
    cropped = src.crop(bbox)

    pad = max(1, int(round(size * padding_ratio)))
    max_dim = size - pad * 2
    cw, ch = cropped.size
    scale = min(max_dim / cw, max_dim / ch)
    new_w = max(1, int(round(cw * scale)))
    new_h = max(1, int(round(ch * scale)))

    resized = cropped.resize((new_w, new_h), Image.Resampling.LANCZOS)
    ox = (size - new_w) // 2
    oy = (size - new_h) // 2

    # Place sprite on transparent canvas
    fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    fg.paste(resized, (ox, oy), resized)

    # Subtle soft drop shadow (L-mode alpha mask -> zero dark edge fringing) so yellow silhouette
    # stays crisp on both light Explorer context menus and dark Windows 11 taskbars
    fg_alpha = fg.getchannel("A")
    shadow_alpha = ImageChops.offset(fg_alpha, 0, max(1, size // 85))
    shadow_alpha = shadow_alpha.filter(ImageFilter.GaussianBlur(max(1.5, size / 56.0)))
    shadow_alpha = shadow_alpha.point(lambda v: int(v * 0.24))
    shadow = Image.new("RGBA", (size, size), (38, 24, 8, 255))
    shadow.putalpha(shadow_alpha)

    return Image.alpha_composite(shadow, fg)


def main() -> None:
    project_root = Path(__file__).resolve().parent.parent
    assets_dir = project_root / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)

    avatar_path = assets_dir / "naiwahub" / "avatar.png"
    ico_sizes = [16, 32, 48, 64, 128, 256]

    if avatar_path.is_file():
        icon_256 = build_from_avatar(avatar_path, size=256, padding_ratio=0.055)
        # Render each ICO size cleanly from the centered 256px master (no upscaling artifacts)
        ico_frames = [
            icon_256 if sz == 256 else icon_256.resize((sz, sz), Image.Resampling.LANCZOS)
            for sz in ico_sizes
        ]
        source_desc = f"authentic Naiwa Hub avatar ({avatar_path.name})"
    else:
        icon_master = build_naiwa_icon()
        icon_256 = icon_master.resize((256, 256), Image.Resampling.LANCZOS)
        ico_frames = [
            icon_master.resize((sz, sz), Image.Resampling.LANCZOS)
            for sz in ico_sizes
        ]
        source_desc = "procedural fallback renderer"

    # Export 256x256 PNG (for tray icon & UI)
    png_path = assets_dir / "icon.png"
    icon_256.save(png_path, format="PNG", optimize=True)

    # Export multi-size ICO (16, 32, 48, 64, 128, 256)
    ico_path = assets_dir / "icon.ico"
    # Save largest frame first and append remaining sizes so Pillow embeds all exact bitmaps
    ico_frames[-1].save(
        ico_path,
        format="ICO",
        sizes=[(sz, sz) for sz in ico_sizes],
        append_images=ico_frames[:-1],
    )

    print(f"[OK] Source: {source_desc}")
    print(f"[OK] Generated {png_path} ({png_path.stat().st_size:,} bytes)")
    print(f"[OK] Generated {ico_path} ({ico_path.stat().st_size:,} bytes) with sizes {ico_sizes}")


if __name__ == "__main__":
    main()
