#!/usr/bin/env python3
"""
Slice, alpha-matte (border flood-fill + white-background color unmixing), foot-align,
and assemble animated transparent WebP keyframes for Naiwa's eat_swallow, chew, and
burp states from the 2x2 generated sprite sheets, updating assets/naiwahub/manifest.json.

Usage:
    python scripts/build_eating_keyframes.py
    python scripts/build_eating_keyframes.py --eat-sheet path/to/eat.jpg --chew-sheet path/to/chew.jpg
"""

from __future__ import annotations

import argparse
import json
import shutil
import struct
import sys
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "assets" / "naiwahub"
MANIFEST_PATH = OUT_DIR / "manifest.json"

DEFAULT_EAT_SHEET = Path(
    r"C:\Users\Glaoy\.gemini\antigravity\brain\14816bcd-724d-468d-9632-7ee453f65060\naiwa_eat_spritesheet_1795949972267.jpg"
)
DEFAULT_CHEW_SHEET = Path(
    r"C:\Users\Glaoy\.gemini\antigravity\brain\14816bcd-724d-468d-9632-7ee453f65060\naiwa_chew_burp_sheet_1795949970130.jpg"
)

TARGET_HEIGHT = 384
FOOT_BASELINE_RATIO = 0.96  # matches walk_in.webp, laugh_intro.webp, point_and_ask.png
CHARACTER_FILL_RATIO = 0.92


def slice_2x2(sheet_path: Path) -> list[np.ndarray]:
    """Slice a 2x2 equal-quadrant sprite sheet into [TL, TR, BL, BR] RGB arrays."""
    rgb = np.array(Image.open(sheet_path).convert("RGB"))
    h, w = rgb.shape[:2]
    mh, mw = h // 2, w // 2
    return [
        rgb[0:mh, 0:mw].copy(),
        rgb[0:mh, mw:w].copy(),
        rgb[mh:h, 0:mw].copy(),
        rgb[mh:h, mw:w].copy(),
    ]


def matte_white_bg_quadrant(quad_rgb: np.ndarray) -> Image.Image:
    """
    Extract a crisp transparent RGBA cutout from a pure-#FFFFFF-background quadrant using:
      1. 16px white padding on all 4 sides so bottom-touching feet still allow outer flood-fill
         to flow freely between the legs without ever clipping a toe pixel.
      2. Border-connected flood-fill ONLY (never globally keying white), so white teeth inside
         E1/E2's mouth and bright belly highlights remain 100% opaque.
      3. Targeted removal of enclosed pure-white arm-on-hip gaps (only when surrounded by warm
         yellow skin, never dark mouth cavities).
      4. Analytical white-background color unmixing (true alpha matting) on the 3px silhouette
         transition band for ZERO white halo on dark wallpapers and crisp edges on light ones.
    """
    pad = 16
    qh, qw = quad_rgb.shape[:2]
    padded = np.pad(quad_rgb, ((pad, pad), (pad, pad), (0, 0)), mode="constant", constant_values=255)
    ph, pw = padded.shape[:2]

    rgb_f = padded.astype(np.float32)
    diff_w = 255.0 - rgb_f
    dist_white = np.sqrt(np.sum(diff_w * diff_w, axis=2))
    chroma = padded.max(axis=2).astype(np.int16) - padded.min(axis=2).astype(np.int16)

    # Pure white background + subtle JPEG compression ripple near #FFFFFF
    bg_cand = (dist_white < 24.0) & (chroma <= 14)

    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(
        bg_cand.astype(np.uint8), connectivity=4
    )
    outer_label = int(labels[0, 0])
    bg_mask = labels == outer_label

    # Remove enclosed pure-white background gaps formed by bent arms (e.g. C3 arm-on-hip triangle)
    # while strictly protecting teeth inside dark mouth cavities (ring around teeth is dark/cool,
    # whereas arm-on-hip gap is pure white surrounded by warm bright yellow skin).
    lab = cv2.cvtColor(padded, cv2.COLOR_RGB2LAB)
    ring_ker = np.ones((7, 7), np.uint8)
    for lbl in range(1, num_labels):
        if lbl == outer_label:
            continue
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        if area < 40:
            continue
        comp = labels == lbl
        if int(padded[comp].min()) < 238:
            continue
        comp_u8 = comp.astype(np.uint8)
        ring = (cv2.dilate(comp_u8, ring_ker) - comp_u8) > 0
        ring_mean_b = float(lab[:, :, 2][ring].mean())
        ring_mean_l = float(lab[:, :, 0][ring].mean())
        if ring_mean_b > 136.0 and ring_mean_l > 140.0:
            bg_mask |= comp

    fg_bin = (~bg_mask).astype(np.uint8)

    # Keep only the largest foreground connected component (Naiwa himself, drop stray specks)
    n_fg, fg_labels, fg_stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    if n_fg > 1:
        largest = 1 + int(np.argmax(fg_stats[1:, cv2.CC_STAT_AREA]))
        fg_bin = (fg_labels == largest).astype(np.uint8)

    # Analytical white-background unmixing along the anti-aliased silhouette band:
    # C_obs = alpha * C_fg + (1 - alpha) * 255
    ker3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    ker5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    sure_fg = cv2.erode(fg_bin, ker5)
    # Include pixels slightly outside fg_bin that carry soft anti-aliased edge coverage
    outer_reach = cv2.dilate(fg_bin, ker3)
    edge_band = (outer_reach > 0) & (sure_fg == 0)

    alpha = np.where(sure_fg > 0, 255.0, 0.0).astype(np.float32)
    out_rgb = rgb_f.copy()

    if np.any(edge_band) and np.any(sure_fg > 0):
        _, nearest_idx = cv2.distanceTransformWithLabels(
            1 - sure_fg, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        solid_coords = np.argwhere(sure_fg > 0)
        ys_e, xs_e = np.where(edge_band)
        lbls = nearest_idx[ys_e, xs_e] - 1
        valid = (lbls >= 0) & (lbls < len(solid_coords))
        ys_e, xs_e, lbls = ys_e[valid], xs_e[valid], lbls[valid]
        src_coords = solid_coords[lbls]

        c_obs = rgb_f[ys_e, xs_e]
        c_fg = rgb_f[src_coords[:, 0], src_coords[:, 1]]
        w_minus_fg = 255.0 - c_fg
        w_minus_obs = 255.0 - c_obs
        denom = np.sum(w_minus_fg * w_minus_fg, axis=1)
        est_a = np.where(
            denom > 25.0,
            np.sum(w_minus_obs * w_minus_fg, axis=1) / np.maximum(denom, 1e-4),
            1.0,
        )
        # Keep true interior edge pixels slightly crisp while dropping near-white JPEG noise
        est_a = np.clip((est_a - 0.04) / (0.96 - 0.04), 0.0, 1.0)
        # Outside fg_bin only retain faint true anti-aliasing (never puff outward on JPEG noise)
        in_fg = fg_bin[ys_e, xs_e] > 0
        est_a = np.where(in_fg, est_a, np.where(est_a > 0.14, est_a * 0.75, 0.0))

        alpha[ys_e, xs_e] = est_a * 255.0
        # Replace silhouette color with pure unmixed interior foreground color (zero white halo!)
        out_rgb[ys_e, xs_e] = c_fg

    # Gently smooth only the alpha silhouette band (never altering interior 255 or exterior 0)
    alpha_smooth = cv2.GaussianBlur(alpha, (0, 0), sigmaX=0.55, sigmaY=0.55)
    alpha = np.where(edge_band, alpha_smooth, alpha)
    alpha[alpha >= 250.0] = 255.0
    alpha[alpha <= 5.0] = 0.0

    # Zero out RGB on fully transparent pixels for clean compression
    out_rgb[alpha == 0.0] = 0.0

    # Crop away the 16px white padding we added
    rgba = np.dstack([np.clip(out_rgb, 0, 255).astype(np.uint8), np.clip(alpha, 0, 255).astype(np.uint8)])
    rgba = rgba[pad : pad + qh, pad : pad + qw]
    return Image.fromarray(rgba, mode="RGBA")


def measure_character(img: Image.Image) -> dict[str, float | int]:
    """Measure opaque bounding box and lower-body foot/leg horizontal center anchor."""
    a = np.array(img.getchannel("A"))
    ys, xs = np.where(a > 12)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bh = y1 - y0 + 1
    bw = x1 - x0 + 1
    # Horizontal anchor = median X of lower 25% (planted legs & feet) so reaching arms never
    # cause Naiwa's grounded body to shift sideways between frames.
    leg_cut = y1 - max(10, int(round(bh * 0.25)))
    leg_xs = xs[ys >= leg_cut]
    anchor_x = float(np.median(leg_xs)) if len(leg_xs) else 0.5 * (x0 + x1)
    return {
        "x0": x0,
        "y0": y0,
        "x1": x1,
        "y1": y1,
        "bw": bw,
        "bh": bh,
        "anchor_x": anchor_x,
    }


def premul_scale(img: Image.Image, scale: float) -> Image.Image:
    """Premultiplied-alpha resize with zero Lanczos alpha ringing."""
    arr = np.array(img, dtype=np.float32)
    h, w = arr.shape[:2]
    nw = max(1, round(w * scale))
    nh = max(1, round(h * scale))
    a = arr[:, :, 3:4] / 255.0
    premul_rgb = arr[:, :, :3] * a
    interp_rgb = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
    interp_a = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    r_rgb = cv2.resize(premul_rgb, (nw, nh), interpolation=interp_rgb)
    r_a = cv2.resize(arr[:, :, 3], (nw, nh), interpolation=interp_a)[:, :, None]
    r_a = np.clip(r_a, 0.0, 255.0)
    r_a[r_a >= 251.0] = 255.0
    r_a[r_a <= 4.0] = 0.0
    denom = np.maximum(r_a / 255.0, 1e-4)
    unpremul_rgb = np.where(r_a > 0.0, np.clip(r_rgb / denom, 0.0, 255.0), 0.0)
    out = np.concatenate([unpremul_rgb, r_a], axis=2).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA")


def assemble_aligned_frames(
    raw_frames: list[Image.Image],
    uniform_scale: float,
    target_height: int = TARGET_HEIGHT,
) -> list[Image.Image]:
    """
    Scale every frame with the exact same uniform_scale and align all frames to a shared
    foot baseline (y = round(target_height * 0.96)) and shared leg/foot horizontal anchor_x,
    sizing the canvas cleanly to fit every frame's full reach without clipping.
    """
    scaled_items: list[tuple[Image.Image, dict[str, float | int]]] = []
    max_left = 0.0
    max_right = 0.0

    for fr in raw_frames:
        m = measure_character(fr)
        cropped = fr.crop((m["x0"], m["y0"], m["x1"] + 1, m["y1"] + 1))
        s_img = premul_scale(cropped, uniform_scale)
        sm = measure_character(s_img)
        left_span = float(sm["anchor_x"]) - float(sm["x0"])
        right_span = float(sm["x1"]) - float(sm["anchor_x"])
        max_left = max(max_left, left_span)
        max_right = max(max_right, right_span)
        scaled_items.append((s_img, sm))

    pad_x = max(12, round(target_height * 0.035))
    # Symmetric horizontal centering around anchor_x when nearly symmetric, or tight-balanced
    # when reaching right (E0) so character center stays natural while nothing clips.
    canvas_w = int(np.ceil(max_left + max_right + 2 * pad_x))
    if canvas_w % 2 == 1:
        canvas_w += 1
    canvas_h = target_height
    if canvas_h % 2 == 1:
        canvas_h += 1

    anchor_canvas_x = pad_x + max_left
    foot_baseline_y = round(canvas_h * FOOT_BASELINE_RATIO)

    out_frames: list[Image.Image] = []
    for s_img, sm in scaled_items:
        paste_x = int(round(anchor_canvas_x - float(sm["anchor_x"])))
        paste_y = int(round(foot_baseline_y - int(sm["y1"]) - 1))
        # Clamp safely in case a tall frame slightly touches top margin
        paste_y = max(2, min(canvas_h - s_img.height, paste_y))
        paste_x = max(0, min(canvas_w - s_img.width, paste_x))
        canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        canvas.paste(s_img, (paste_x, paste_y), s_img)
        out_frames.append(canvas)

    return out_frames


def verify_webp_riff(path: Path) -> tuple[int, list[int]]:
    """Read actual loop_count (ANIM) and per-frame durations (ANMF) from RIFF WebP binary."""
    raw = path.read_bytes()
    pos = 12
    loop_count = -1
    durs: list[int] = []
    while pos + 8 <= len(raw):
        cid = raw[pos : pos + 4]
        sz = struct.unpack("<I", raw[pos + 4 : pos + 8])[0]
        payload = raw[pos + 8 : pos + 8 + sz]
        if cid == b"ANIM" and len(payload) >= 6:
            loop_count = struct.unpack("<H", payload[4:6])[0]
        elif cid == b"ANMF" and len(payload) >= 15:
            b = payload[12:15]
            durs.append(b[0] | (b[1] << 8) | (b[2] << 16))
        pos += 8 + sz + (sz & 1)
    return loop_count, durs


def save_animated_webp(
    frames: list[Image.Image], durations: list[int], loop: int, out_path: Path
) -> tuple[int, int, int, list[int]]:
    frames[0].save(
        out_path,
        format="WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=durations,
        loop=loop,
        lossless=False,
        quality=94,
        alpha_quality=100,
        method=6,
        exact=True,
    )
    loop_read, durs_read = verify_webp_riff(out_path)
    w, h = frames[0].size
    return w, h, loop_read, durs_read


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build transparent animated WebPs for eat_swallow, chew, and burp states."
    )
    parser.add_argument("--eat-sheet", type=Path, default=DEFAULT_EAT_SHEET)
    parser.add_argument("--chew-sheet", type=Path, default=DEFAULT_CHEW_SHEET)
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Loading eat sheet:  {args.eat_sheet}")
    e_quads = slice_2x2(args.eat_sheet)
    print(f"Loading chew sheet: {args.chew_sheet}")
    c_quads = slice_2x2(args.chew_sheet)

    e_frames = [matte_white_bg_quadrant(q) for q in e_quads]  # [E0, E1, E2, E3]
    c_frames = [matte_white_bg_quadrant(q) for q in c_quads]  # [C0, C1, C2, C3]

    # Compute ONE shared standing-height scale across all 8 frames so visual scale is 100%
    # consistent across eat_swallow -> chew -> burp and matches walk_in / laugh_intro / point_and_ask!
    standing_heights = [
        measure_character(e_frames[1])["bh"],
        measure_character(e_frames[3])["bh"],
        measure_character(c_frames[0])["bh"],
        measure_character(c_frames[2])["bh"],
        measure_character(c_frames[3])["bh"],
    ]
    ref_standing_h = float(max(standing_heights))
    uniform_scale = (TARGET_HEIGHT * CHARACTER_FILL_RATIO) / ref_standing_h
    print(
        f"Reference standing height={ref_standing_h:.0f}px -> uniform_scale={uniform_scale:.4f} "
        f"(standing target={ref_standing_h * uniform_scale:.1f}px on {TARGET_HEIGHT}px canvas)"
    )

    # 1. eat_swallow.webp: [E0: 150ms, E1: 270ms, E2: 180ms, E3: 200ms], loop=1
    eat_aligned = assemble_aligned_frames(
        [e_frames[0], e_frames[1], e_frames[2], e_frames[3]], uniform_scale
    )
    eat_path = OUT_DIR / "eat_swallow.webp"
    ew, eh, eloop, edurs = save_animated_webp(
        eat_aligned, [150, 270, 180, 200], loop=1, out_path=eat_path
    )
    print(
        f"  [eat_swallow] -> {eat_path.name:16s} {ew}x{eh} loop={eloop} durs={edurs} ({eat_path.stat().st_size:,}B)"
    )

    # Remove obsolete static eat_swallow.png if present
    old_eat_png = OUT_DIR / "eat_swallow.png"
    if old_eat_png.exists():
        old_eat_png.unlink()
        print(f"  Removed obsolete {old_eat_png.name}")

    # 2. chew.webp: [C0: 135ms, C1: 110ms, C2: 135ms, C1: 110ms], loop=0
    chew_aligned = assemble_aligned_frames(
        [c_frames[0], c_frames[1], c_frames[2], c_frames[1]], uniform_scale
    )
    chew_path = OUT_DIR / "chew.webp"
    cw, ch, cloop, cdurs = save_animated_webp(
        chew_aligned, [135, 110, 135, 110], loop=0, out_path=chew_path
    )
    print(
        f"  [chew       ] -> {chew_path.name:16s} {cw}x{ch} loop={cloop} durs={cdurs} ({chew_path.stat().st_size:,}B)"
    )

    # 3. burp.webp: [E3: 200ms, C3: 700ms, E3: 220ms], loop=1
    burp_aligned = assemble_aligned_frames(
        [e_frames[3], c_frames[3], e_frames[3]], uniform_scale
    )
    burp_path = OUT_DIR / "burp.webp"
    bw, bh, bloop, bdurs = save_animated_webp(
        burp_aligned, [200, 700, 220], loop=1, out_path=burp_path
    )
    print(
        f"  [burp       ] -> {burp_path.name:16s} {bw}x{bh} loop={bloop} durs={bdurs} ({burp_path.stat().st_size:,}B)"
    )

    # 4. Update chew_burp.webp to match chew.webp as backward-compatible fallback
    chew_burp_path = OUT_DIR / "chew_burp.webp"
    shutil.copy2(chew_path, chew_burp_path)
    print(
        f"  [chew_burp  ] -> {chew_burp_path.name:16s} copied from chew.webp ({chew_burp_path.stat().st_size:,}B)"
    )

    # 5. Update manifest.json preserving all other existing states & avatar cleanly
    manifest: dict[str, Any] = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    states: dict[str, Any] = manifest["states"]

    new_states: dict[str, Any] = {}
    for key, val in states.items():
        if key == "eat_swallow":
            new_states["eat_swallow"] = {
                "file": "eat_swallow.webp",
                "animated": True,
                "facing": "right",
                "width": ew,
                "height": eh,
                "loopOnce": True,
                "sourceTitle": "奶蛙伸手张大嘴吞咽咀嚼关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            }
        elif key == "chew_burp":
            new_states["chew"] = {
                "file": "chew.webp",
                "animated": True,
                "facing": "front",
                "width": cw,
                "height": ch,
                "sourceTitle": "奶蛙鼓腮左右咀嚼关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            }
            new_states["burp"] = {
                "file": "burp.webp",
                "animated": True,
                "facing": "front",
                "width": bw,
                "height": bh,
                "loopOnce": True,
                "sourceTitle": "奶蛙摸肚满足打嗝关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            }
            new_states["chew_burp"] = {
                "file": "chew.webp",
                "animated": True,
                "facing": "front",
                "width": cw,
                "height": ch,
                "sourceTitle": "奶蛙鼓腮左右咀嚼关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            }
        elif key in ("chew", "burp"):
            # Already inserted cleanly right beside chew_burp
            continue
        else:
            new_states[key] = val

    manifest["states"] = new_states
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Updated {MANIFEST_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
