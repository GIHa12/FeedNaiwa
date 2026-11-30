#!/usr/bin/env python3
"""
Build the unified bright sunny-yellow Naiwa (奶蛙) sprite set in `assets/naiwahub/`.

Pipeline:
  1. Slice & alpha-matte (16px white pad + outer border flood-fill + warm-ring enclosed
     arm-hole removal protecting white teeth + analytical white-background color unmixing)
     from the 3 source 2x2 sprite sheets:
       - Emotion sheet (L0, L1, P0, A0) -> laugh_intro.webp, laugh_outro.webp,
         point_and_ask.png, avatar.png (256x256)
       - Eat sheet (E0, E1, E2, E3) -> eat_swallow.webp
       - Chew & Burp sheet (C0, C1, C2, C3) -> chew.webp, chew_burp.webp, burp.webp
  2. Color-harmonize & shadow-lift ALL 10 states (the 3 extracted sheets + the 4 existing
     long-legged animated WebPs: walk_in, run_away, cancel_retreat, file_locked) to one
     unified luminous golden-yellow, minimal-shadow palette while preserving deep black
     pupils, crisp white teeth, mint-green irises, rosy cheeks, and exact alpha.
  3. Foot-align (96% baseline on 384px canvas, ~353px standing height, lower-25% leg X
     anchor) for zero size or grounding jump across transitions.
  4. Update `assets/naiwahub/manifest.json` with exact dimensions, facing, animated, and
     loopOnce metadata, and optionally emit a dark+light contact strip to `%TEMP%`.

Usage:
    python scripts/build_hybrid_bright_sprites.py
    python scripts/build_hybrid_bright_sprites.py --preview
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import struct
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageSequence

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "assets" / "naiwahub"
MANIFEST_PATH = OUT_DIR / "manifest.json"

DEFAULT_EMOTION_SHEET = Path(
    r"C:\Users\Glaoy\.gemini\antigravity\brain\14816bcd-724d-468d-9632-7ee453f65060\nailong_2x2_sprite_sheet_1795955515012.jpg"
)
DEFAULT_EAT_SHEET = Path(
    r"C:\Users\Glaoy\.gemini\antigravity\brain\14816bcd-724d-468d-9632-7ee453f65060\nailong_eating_swallowing_2x2_1795955511833.jpg"
)
DEFAULT_CHEW_SHEET = Path(
    r"C:\Users\Glaoy\.gemini\antigravity\brain\14816bcd-724d-468d-9632-7ee453f65060\naiwa_chew_burp_spritesheet_1795954408027.jpg"
)
DEFAULT_ORIG_BACKUP_DIR = Path(os.environ.get("TEMP", "/tmp")) / "naiwahub_orig_backup"

TARGET_HEIGHT = 384
FOOT_BASELINE_RATIO = 0.96  # feet at y=369 matching walk_in.webp
CHARACTER_FILL_RATIO = 0.92  # ~353px standing height on 384px canvas
CHEW_FILL_RATIO = 0.905  # ~348px standing height so chubbier chew/burp matches visual volume of E3/L0


@dataclass(frozen=True)
class ColorProfile:
    """CIELAB shadow-lift and warm golden-yellow harmonization parameters."""

    gamma: float       # < 1.0 lifts overall luminance smoothly (with black protection)
    shadow_lift: float  # bell-curve lift focused on lower-midtone muddy body shadows
    delta_a: float     # shift LAB 'a' on warm yellow skin (negative removes orange/red cast)
    b_scale: float     # scale LAB (b - 128) on warm yellow skin (>1 enriches sunny gold)
    belly_l_boost: float = 0.0  # optional gentle lift on cream belly


# Tuned so all 10 states converge to one bright luminous golden-yellow palette:
# Target yellow body: LAB L ~ 206-210, a ~ 130.5-131.5, b ~ 184-189, p10 L >= 165.
COLOR_PROFILES: dict[str, ColorProfile] = {
    "emotion": ColorProfile(gamma=0.74, shadow_lift=0.095, delta_a=-4.3, b_scale=1.13),
    "eat": ColorProfile(gamma=0.73, shadow_lift=0.098, delta_a=-4.6, b_scale=1.13),
    "chew": ColorProfile(gamma=0.86, shadow_lift=0.065, delta_a=+1.7, b_scale=1.42),
    "walk_in": ColorProfile(gamma=0.95, shadow_lift=0.055, delta_a=-0.8, b_scale=1.06),
    "run_away": ColorProfile(gamma=0.96, shadow_lift=0.055, delta_a=-0.4, b_scale=0.98),
    "cancel_retreat": ColorProfile(gamma=0.95, shadow_lift=0.055, delta_a=-1.6, b_scale=1.10),
    "file_locked": ColorProfile(gamma=0.91, shadow_lift=0.068, delta_a=-1.1, b_scale=1.02),
}

EXISTING_WEBPS = ("walk_in.webp", "run_away.webp", "cancel_retreat.webp", "file_locked.webp")


def smoothstep(edge0: float, edge1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - edge0) / max(edge1 - edge0, 1e-6), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def harmonize_bright_golden_rgba(img: Image.Image, profile: ColorProfile) -> Image.Image:
    """
    Apply smooth shadow-lift & warm sunny-yellow harmonization in CIELAB while preserving:
      - Exact alpha channel (zero alteration to transparency or edge matte)
      - Deep black pupils / eye lines (smooth black protection below LAB L=58)
      - Pure white teeth (chroma protection below chroma=10..24)
      - Mint-green irises & rosy cheeks (hue band targeting yellow-gold body skin)
    """
    arr = np.array(img.convert("RGBA"))
    alpha = arr[:, :, 3]
    rgb_u8 = arr[:, :, :3]
    fg_mask = alpha > 0
    if not np.any(fg_mask):
        return img.copy()

    lab = cv2.cvtColor(rgb_u8, cv2.COLOR_RGB2LAB).astype(np.float32)
    L = lab[:, :, 0]
    a = lab[:, :, 1]
    b = lab[:, :, 2]

    # Protect pure black pupils, smile creases, and squint eye arcs
    black_protect = smoothstep(22.0, 60.0, L)

    # Smooth shadow-lift + high-key luminance curve
    L_norm = np.clip(L / 255.0, 0.0, 1.0)
    # Shadow bell peaks around L_norm ~ 0.30..0.55 (muddy lower-belly/thigh shadows)
    shadow_bell = np.power(1.0 - L_norm, 1.35) * np.power(np.maximum(L_norm, 1e-5), 0.55) * 3.8
    L_gamma = np.power(np.maximum(L_norm, 1e-5), profile.gamma)
    L_target = np.clip(L_gamma + profile.shadow_lift * shadow_bell, 0.0, 1.0) * 255.0
    # Blend using black_protect so deep blacks never wash out to grey
    L_new = L + (L_target - L) * black_protect

    # Warm yellow skin mask in LAB (a-128, b-128) polar space
    da = a - 128.0
    db = b - 128.0
    chroma = np.sqrt(da * da + db * db)
    hue_deg = np.degrees(np.arctan2(db, da))  # yellow ~ 75..95 deg, pink/red ~ 10..48 deg, green ~ 125..165 deg

    # Target warm yellow/gold body & cream belly while excluding:
    # - white teeth (chroma < 10)
    # - rosy blush / red tongue / dark mouth interior (hue < 56 deg)
    # - mint-green irises (hue > 106 deg)
    has_chroma = smoothstep(10.0, 24.0, chroma)
    yellow_hue_w = smoothstep(54.0, 68.0, hue_deg) * (1.0 - smoothstep(98.0, 114.0, hue_deg))
    warm_w = yellow_hue_w * has_chroma * black_protect

    a_new = a + profile.delta_a * warm_w
    b_new = 128.0 + db * (1.0 + (profile.b_scale - 1.0) * warm_w)

    # Slight soft saturation lift on mid-shadow golden transitions so lifted shadows stay golden, not chalky
    shadow_sat_boost = 1.0 + 0.06 * shadow_bell * warm_w
    b_new = 128.0 + (b_new - 128.0) * shadow_sat_boost

    lab_out = np.stack(
        [
            np.clip(L_new, 0.0, 255.0),
            np.clip(a_new, 0.0, 255.0),
            np.clip(b_new, 0.0, 255.0),
        ],
        axis=2,
    ).astype(np.uint8)
    rgb_out = cv2.cvtColor(lab_out, cv2.COLOR_LAB2RGB)

    # Keep fully transparent pixels strictly zeroed RGB
    out = np.empty_like(arr)
    out[:, :, :3] = np.where(fg_mask[:, :, None], rgb_out, 0)
    out[:, :, 3] = alpha
    return Image.fromarray(out, mode="RGBA")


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


def matte_white_bg_quadrant(quad_rgb: np.ndarray, label: str = "") -> Image.Image:
    """
    Extract a crisp transparent RGBA cutout from a pure-#FFFFFF-background quadrant using:
      1. 16px white padding on all 4 sides so outer flood-fill flows cleanly all around.
      2. Border-connected flood-fill ONLY (never globally keying white), keeping white teeth
         in L0/L1/E1/E2 and bright belly highlights 100% opaque.
      3. Targeted removal of enclosed pure-white arm-on-hip gaps (only when surrounded by warm
         bright yellow skin, never dark/cool mouth cavities around teeth).
      4. Analytical white-background color unmixing along the silhouette transition band for
         ZERO white halo on dark (#162030) and light (#F8FAFC) backgrounds.
    """
    pad = 16
    qh, qw = quad_rgb.shape[:2]
    padded = np.pad(quad_rgb, ((pad, pad), (pad, pad), (0, 0)), mode="constant", constant_values=255)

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
    # while strictly protecting teeth inside dark mouth cavities.
    lab = cv2.cvtColor(padded, cv2.COLOR_RGB2LAB)
    ring_ker = np.ones((7, 7), np.uint8)
    for lbl in range(1, num_labels):
        if lbl == outer_label:
            continue
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        if area < 35:
            continue
        comp = labels == lbl
        min_rgb = int(padded[comp].min())
        comp_u8 = comp.astype(np.uint8)
        ring = (cv2.dilate(comp_u8, ring_ker) - comp_u8) > 0
        ring_mean_b = float(lab[:, :, 2][ring].mean())
        ring_mean_l = float(lab[:, :, 0][ring].mean())
        ring_mean_a = float(lab[:, :, 1][ring].mean())
        # Warm yellow skin ring: high b (>136), bright L (>140), non-reddish (a < 142)
        if min_rgb >= 236 and ring_mean_b > 136.0 and ring_mean_l > 140.0 and ring_mean_a < 142.0:
            bg_mask |= comp
            print(
                f"    [hole cleared] {label}: area={area}px min_rgb={min_rgb} "
                f"ring(L={ring_mean_l:.1f}, a={ring_mean_a:.1f}, b={ring_mean_b:.1f})"
            )
        else:
            print(
                f"    [protected   ] {label}: area={area}px min_rgb={min_rgb} "
                f"ring(L={ring_mean_l:.1f}, a={ring_mean_a:.1f}, b={ring_mean_b:.1f})"
            )

    fg_bin = (~bg_mask).astype(np.uint8)

    # Keep only the largest foreground connected component (drop stray JPEG specks)
    n_fg, fg_labels, fg_stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    if n_fg > 1:
        largest = 1 + int(np.argmax(fg_stats[1:, cv2.CC_STAT_AREA]))
        fg_bin = (fg_labels == largest).astype(np.uint8)

    # Analytical white-background unmixing along the anti-aliased silhouette band:
    # C_obs = alpha * C_fg + (1 - alpha) * 255
    ker3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    ker5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    sure_fg = cv2.erode(fg_bin, ker5)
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
        est_a = np.clip((est_a - 0.04) / (0.96 - 0.04), 0.0, 1.0)
        in_fg = fg_bin[ys_e, xs_e] > 0
        est_a = np.where(in_fg, est_a, np.where(est_a > 0.14, est_a * 0.75, 0.0))

        alpha[ys_e, xs_e] = est_a * 255.0
        # Pure unmixed interior foreground color on silhouette band -> ZERO white halo!
        out_rgb[ys_e, xs_e] = c_fg

    alpha_smooth = cv2.GaussianBlur(alpha, (0, 0), sigmaX=0.55, sigmaY=0.55)
    alpha = np.where(edge_band, alpha_smooth, alpha)
    alpha[alpha >= 250.0] = 255.0
    alpha[alpha <= 5.0] = 0.0
    out_rgb[alpha == 0.0] = 0.0

    rgba = np.dstack(
        [np.clip(out_rgb, 0, 255).astype(np.uint8), np.clip(alpha, 0, 255).astype(np.uint8)]
    )
    rgba = rgba[pad : pad + qh, pad : pad + qw]
    return Image.fromarray(rgba, mode="RGBA")


def measure_character(img: Image.Image) -> dict[str, float | int]:
    """Measure opaque bounding box and lower-25% planted-legs horizontal center anchor."""
    a = np.array(img.getchannel("A"))
    ys, xs = np.where(a > 12)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    bh = y1 - y0 + 1
    bw = x1 - x0 + 1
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
    """Premultiplied-alpha resize with zero Lanczos alpha ringing or fringe darkening."""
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
    Scale every frame with uniform_scale and align all frames to a shared foot baseline
    (y = round(target_height * 0.96)) and shared lower-body leg horizontal anchor_x.
    """
    scaled_items: list[tuple[Image.Image, dict[str, float | int]]] = []
    max_left = 0.0
    max_right = 0.0

    for fr in raw_frames:
        m = measure_character(fr)
        cropped = fr.crop((int(m["x0"]), int(m["y0"]), int(m["x1"]) + 1, int(m["y1"]) + 1))
        s_img = premul_scale(cropped, uniform_scale)
        sm = measure_character(s_img)
        left_span = float(sm["anchor_x"]) - float(sm["x0"])
        right_span = float(sm["x1"]) - float(sm["anchor_x"])
        max_left = max(max_left, left_span)
        max_right = max(max_right, right_span)
        scaled_items.append((s_img, sm))

    pad_x = max(12, round(target_height * 0.035))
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
        paste_y = max(2, min(canvas_h - s_img.height, paste_y))
        paste_x = max(0, min(canvas_w - s_img.width, paste_x))
        canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        canvas.paste(s_img, (paste_x, paste_y), s_img)
        out_frames.append(canvas)

    return out_frames


def build_avatar_256(raw_a0: Image.Image, size: int = 256, padding_ratio: float = 0.05) -> Image.Image:
    """Create a crisp centered 256x256 transparent RGBA portrait from A0."""
    m = measure_character(raw_a0)
    cropped = raw_a0.crop((int(m["x0"]), int(m["y0"]), int(m["x1"]) + 1, int(m["y1"]) + 1))
    pad = max(2, int(round(size * padding_ratio)))
    max_dim = size - pad * 2
    scale = min(max_dim / cropped.width, max_dim / cropped.height)
    scaled = premul_scale(cropped, scale)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ox = (size - scaled.width) // 2
    oy = (size - scaled.height) // 2
    canvas.paste(scaled, (ox, oy), scaled)
    return canvas


def read_webp_riff(path: Path) -> tuple[int, list[int]]:
    """Read actual loop_count (ANIM) and per-frame durations (ANMF) from RIFF WebP binary."""
    raw = path.read_bytes()
    pos = 12
    loop_count = 0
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
        quality=95,
        alpha_quality=100,
        method=6,
        exact=True,
    )
    loop_read, durs_read = read_webp_riff(out_path)
    w, h = frames[0].size
    return w, h, loop_read, durs_read


def log_yellow_stats(name: str, img: Image.Image) -> None:
    arr = np.array(img.convert("RGBA"))
    fg = arr[arr[:, :, 3] > 200, :3]
    if len(fg) == 0:
        return
    bgr = fg[:, ::-1].reshape(-1, 1, 3)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).reshape(-1, 3).astype(np.float32)
    ym = (hsv[:, 0] >= 12) & (hsv[:, 0] <= 34) & (hsv[:, 1] >= 70) & (hsv[:, 2] >= 120)
    if not np.any(ym):
        return
    ylab = lab[ym]
    yrgb = fg[ym].astype(np.float32)
    print(
        f"  [color] {name:16s} RGB={yrgb.mean(0).round(1)} "
        f"LAB=({ylab[:,0].mean():.1f}, {ylab[:,1].mean():.1f}, {ylab[:,2].mean():.1f}) "
        f"L_p10={np.percentile(ylab[:,0], 10):.1f}"
    )


def save_contact_strip(
    preview_items: list[tuple[str, Image.Image]],
    avatar_img: Image.Image,
    zoom_items: list[tuple[str, Image.Image]],
    out_path: Path,
) -> None:
    """Render a dark (#162030) + light (#F8FAFC) transition contact strip with feet baseline guide."""
    pad = 12
    label_h = 24
    row_h = TARGET_HEIGHT + label_h
    total_w = sum(im.width + pad for _, im in preview_items) + pad
    total_h = row_h * 2 + 24

    canvas = Image.new("RGBA", (total_w, total_h), (22, 32, 48, 255))
    light_strip = Image.new("RGBA", (total_w, row_h + 12), (248, 250, 252, 255))
    canvas.paste(light_strip, (0, row_h + 12))
    draw = ImageDraw.Draw(canvas)

    foot_y = round(TARGET_HEIGHT * FOOT_BASELINE_RATIO)
    # Subtle baseline guide lines (cyan on dark, indigo on light)
    draw.line([(0, label_h + foot_y), (total_w, label_h + foot_y)], fill=(56, 189, 248, 90), width=1)
    draw.line(
        [(0, row_h + 12 + label_h + foot_y), (total_w, row_h + 12 + label_h + foot_y)],
        fill=(99, 102, 241, 90),
        width=1,
    )

    x = pad
    for name, im in preview_items:
        draw.text((x + 4, 4), name, fill=(226, 232, 240, 255))
        canvas.alpha_composite(im, (x, label_h))
        draw.text((x + 4, row_h + 16), name, fill=(30, 41, 59, 255))
        canvas.alpha_composite(im, (x, row_h + 12 + label_h))
        x += im.width + pad

    canvas.convert("RGB").save(out_path)
    print(f"Saved transition contact strip: {out_path}")

    # Also save detail zoom strip (teeth, C3 arm hole, avatar on dark + light)
    zoom_path = out_path.with_name(out_path.stem + "_details.png")
    cell = 280
    all_details = zoom_items + [("avatar_256", avatar_img)]
    zw = len(all_details) * (cell + 12) + 12
    zh = (cell + 24) * 2 + 16
    zcanvas = Image.new("RGBA", (zw, zh), (22, 32, 48, 255))
    zcanvas.paste(Image.new("RGBA", (zw, cell + 32), (248, 250, 252, 255)), (0, cell + 32))
    zdraw = ImageDraw.Draw(zcanvas)
    zx = 12
    for name, im in all_details:
        fit = im.copy()
        fit.thumbnail((cell, cell), Image.Resampling.LANCZOS)
        ox = zx + (cell - fit.width) // 2
        oy = 22 + (cell - fit.height) // 2
        zdraw.text((zx + 4, 4), name, fill=(226, 232, 240, 255))
        zcanvas.alpha_composite(fit, (ox, oy))
        zdraw.text((zx + 4, cell + 36), name, fill=(30, 41, 59, 255))
        zcanvas.alpha_composite(fit, (ox, cell + 32 + 22 + (cell - fit.height) // 2))
        zx += cell + 12
    zcanvas.convert("RGB").save(zoom_path)
    print(f"Saved detail check strip:       {zoom_path}")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Build unified bright sunny-yellow sprites for all 10 Naiwa states + avatar."
    )
    parser.add_argument("--emotion-sheet", type=Path, default=DEFAULT_EMOTION_SHEET)
    parser.add_argument("--eat-sheet", type=Path, default=DEFAULT_EAT_SHEET)
    parser.add_argument("--chew-sheet", type=Path, default=DEFAULT_CHEW_SHEET)
    parser.add_argument("--orig-webp-dir", type=Path, default=DEFAULT_ORIG_BACKUP_DIR)
    parser.add_argument("--preview", action="store_true", help="Write dark+light contact strips to %TEMP%")
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    args.orig_webp_dir.mkdir(parents=True, exist_ok=True)

    # Ensure idempotent backups of the 4 existing WebPs before modifying them
    for fname in EXISTING_WEBPS:
        backup_p = args.orig_webp_dir / fname
        live_p = OUT_DIR / fname
        if not backup_p.is_file():
            if not live_p.is_file():
                raise FileNotFoundError(f"Missing existing WebP: {live_p}")
            shutil.copy2(live_p, backup_p)
            print(f"Backed up original {fname} -> {backup_p}")

    # ------------------------------------------------------------------
    # 1. Slice, alpha-matte, and color-harmonize the 3 JPEG sheets
    # ------------------------------------------------------------------
    print(f"Loading emotion sheet: {args.emotion_sheet}")
    emo_quads = slice_2x2(args.emotion_sheet)
    emo_labels = ["L0", "L1", "P0", "A0"]
    emo_frames = [
        harmonize_bright_golden_rgba(matte_white_bg_quadrant(q, lbl), COLOR_PROFILES["emotion"])
        for q, lbl in zip(emo_quads, emo_labels)
    ]
    L0, L1, P0, A0 = emo_frames

    print(f"Loading eat sheet:     {args.eat_sheet}")
    eat_quads = slice_2x2(args.eat_sheet)
    eat_labels = ["E0", "E1", "E2", "E3"]
    eat_frames = [
        harmonize_bright_golden_rgba(matte_white_bg_quadrant(q, lbl), COLOR_PROFILES["eat"])
        for q, lbl in zip(eat_quads, eat_labels)
    ]
    E0, E1, E2, E3 = eat_frames

    print(f"Loading chew sheet:    {args.chew_sheet}")
    chew_quads = slice_2x2(args.chew_sheet)
    chew_labels = ["C0", "C1", "C2", "C3"]
    chew_frames = [
        harmonize_bright_golden_rgba(matte_white_bg_quadrant(q, lbl), COLOR_PROFILES["chew"])
        for q, lbl in zip(chew_quads, chew_labels)
    ]
    C0, C1, C2, C3 = chew_frames

    # Shared scale for long-legged sheets (emotion + eat) -> standing ~353px on 384px canvas
    longleg_standing_h = float(
        max(
            measure_character(L0)["bh"],
            measure_character(P0)["bh"],
            measure_character(E3)["bh"],
        )
    )
    scale_longleg = (TARGET_HEIGHT * CHARACTER_FILL_RATIO) / longleg_standing_h

    # Shared scale for chew & burp -> standing ~348px so head/torso volume matches E3/L0 seamlessly
    chew_standing_h = float(max(measure_character(C0)["bh"], measure_character(C2)["bh"]))
    scale_chew = (TARGET_HEIGHT * CHEW_FILL_RATIO) / chew_standing_h

    print(
        f"Scales: longleg={scale_longleg:.4f} (ref={longleg_standing_h:.0f}px -> {longleg_standing_h*scale_longleg:.1f}px), "
        f"chew={scale_chew:.4f} (ref={chew_standing_h:.0f}px -> {chew_standing_h*scale_chew:.1f}px)"
    )

    # ------------------------------------------------------------------
    # 2. Save Emotion sheet outputs: laugh_intro, laugh_outro, point_and_ask, avatar
    # ------------------------------------------------------------------
    laugh_intro_frames = assemble_aligned_frames([L0, L1], scale_longleg)
    li_w, li_h, li_loop, li_durs = save_animated_webp(
        laugh_intro_frames, [145, 145], loop=0, out_path=OUT_DIR / "laugh_intro.webp"
    )
    print(f"  [laugh_intro   ] {li_w}x{li_h} loop={li_loop} durs={li_durs} ({(OUT_DIR/'laugh_intro.webp').stat().st_size:,}B)")

    laugh_outro_frames = assemble_aligned_frames([L1, L0], scale_longleg)
    lo_w, lo_h, lo_loop, lo_durs = save_animated_webp(
        laugh_outro_frames, [130, 130], loop=0, out_path=OUT_DIR / "laugh_outro.webp"
    )
    print(f"  [laugh_outro   ] {lo_w}x{lo_h} loop={lo_loop} durs={lo_durs} ({(OUT_DIR/'laugh_outro.webp').stat().st_size:,}B)")

    point_img = assemble_aligned_frames([P0], scale_longleg)[0]
    point_path = OUT_DIR / "point_and_ask.png"
    point_img.save(point_path, format="PNG", optimize=True)
    p_w, p_h = point_img.size
    print(f"  [point_and_ask ] {p_w}x{p_h} static PNG ({point_path.stat().st_size:,}B)")

    avatar_img = build_avatar_256(A0, size=256, padding_ratio=0.05)
    avatar_path = OUT_DIR / "avatar.png"
    avatar_img.save(avatar_path, format="PNG", optimize=True)
    print(f"  [avatar        ] 256x256 static PNG ({avatar_path.stat().st_size:,}B)")

    # ------------------------------------------------------------------
    # 3. Save Eat sheet output: eat_swallow.webp
    # ------------------------------------------------------------------
    eat_aligned = assemble_aligned_frames([E0, E1, E2, E3], scale_longleg)
    ew, eh, eloop, edurs = save_animated_webp(
        eat_aligned, [150, 270, 180, 200], loop=1, out_path=OUT_DIR / "eat_swallow.webp"
    )
    print(f"  [eat_swallow   ] {ew}x{eh} loop={eloop} durs={edurs} ({(OUT_DIR/'eat_swallow.webp').stat().st_size:,}B)")

    # ------------------------------------------------------------------
    # 4. Save Chew & Burp outputs: chew.webp, chew_burp.webp, burp.webp
    # ------------------------------------------------------------------
    chew_aligned = assemble_aligned_frames([C0, C1, C2, C1], scale_chew)
    cw, ch, cloop, cdurs = save_animated_webp(
        chew_aligned, [135, 110, 135, 110], loop=0, out_path=OUT_DIR / "chew.webp"
    )
    print(f"  [chew          ] {cw}x{ch} loop={cloop} durs={cdurs} ({(OUT_DIR/'chew.webp').stat().st_size:,}B)")

    shutil.copy2(OUT_DIR / "chew.webp", OUT_DIR / "chew_burp.webp")
    print(f"  [chew_burp     ] copied from chew.webp ({(OUT_DIR/'chew_burp.webp').stat().st_size:,}B)")

    burp_aligned = assemble_aligned_frames([C1, C3], scale_chew)
    bw, bh, bloop, bdurs = save_animated_webp(
        burp_aligned, [150, 900], loop=1, out_path=OUT_DIR / "burp.webp"
    )
    print(f"  [burp          ] {bw}x{bh} loop={bloop} durs={bdurs} ({(OUT_DIR/'burp.webp').stat().st_size:,}B)")

    # ------------------------------------------------------------------
    # 5. Color-harmonize & shadow-lift the 4 existing long-legged WebPs
    # ------------------------------------------------------------------
    existing_meta: dict[str, tuple[int, int, Image.Image]] = {}
    for fname in EXISTING_WEBPS:
        state_key = fname.removesuffix(".webp")
        src_p = args.orig_webp_dir / fname
        dst_p = OUT_DIR / fname
        orig_loop, orig_durs = read_webp_riff(src_p)
        im = Image.open(src_p)
        frames_in = [f.convert("RGBA") for f in ImageSequence.Iterator(im)]
        if len(orig_durs) != len(frames_in):
            orig_durs = [int(f.info.get("duration", 100)) for f in ImageSequence.Iterator(im)]
        profile = COLOR_PROFILES[state_key]
        frames_out = [harmonize_bright_golden_rgba(fr, profile) for fr in frames_in]
        w, h, lp, durs_out = save_animated_webp(frames_out, orig_durs, loop=0, out_path=dst_p)
        existing_meta[state_key] = (w, h, frames_out[0])
        print(
            f"  [{state_key:14s}] {w}x{h} frames={len(frames_out)} loop={lp} "
            f"durs={durs_out} ({dst_p.stat().st_size:,}B)"
        )

    # ------------------------------------------------------------------
    # 6. Log unified yellow color stats across all states
    # ------------------------------------------------------------------
    print("\nUnified Golden-Yellow Color Verification:")
    state_samples: list[tuple[str, Image.Image]] = [
        ("walk_in", existing_meta["walk_in"][2]),
        ("laugh_L0", laugh_intro_frames[0]),
        ("laugh_L1", laugh_intro_frames[1]),
        ("point_P0", point_img),
        ("eat_E0", eat_aligned[0]),
        ("eat_E1", eat_aligned[1]),
        ("eat_E2", eat_aligned[2]),
        ("eat_E3", eat_aligned[3]),
        ("chew_C0", chew_aligned[0]),
        ("chew_C1", chew_aligned[1]),
        ("burp_C3", burp_aligned[1]),
        ("run_away", existing_meta["run_away"][2]),
        ("cancel_retreat", existing_meta["cancel_retreat"][2]),
        ("file_locked", existing_meta["file_locked"][2]),
    ]
    for name, sample_im in state_samples:
        log_yellow_stats(name, sample_im)

    # ------------------------------------------------------------------
    # 7. Update assets/naiwahub/manifest.json cleanly
    # ------------------------------------------------------------------
    manifest: dict[str, Any] = {
        "source": "https://naiwahub.com/zh/memes",
        "states": {
            "walk_in": {
                "file": "walk_in.webp",
                "animated": True,
                "facing": "right",
                "width": existing_meta["walk_in"][0],
                "height": existing_meta["walk_in"][1],
                "sourceTitle": "奶蛙侧身向右跑",
                "sourceUrl": "https://naiwahub.com/zh/memes/dot-naiwa-2025",
            },
            "laugh_intro": {
                "file": "laugh_intro.webp",
                "animated": True,
                "facing": "right",
                "width": li_w,
                "height": li_h,
                "sourceTitle": "奶蛙长腿捧腹大笑（站立+青蛙蹲）",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "point_and_ask": {
                "file": "point_and_ask.png",
                "animated": False,
                "facing": "right",
                "width": p_w,
                "height": p_h,
                "sourceTitle": "奶蛙长腿叉腰指前方询问",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "eat_swallow": {
                "file": "eat_swallow.webp",
                "animated": True,
                "loopOnce": True,
                "facing": "right",
                "width": ew,
                "height": eh,
                "sourceTitle": "奶蛙长腿伸手张嘴吞咽关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "chew": {
                "file": "chew.webp",
                "animated": True,
                "facing": "front",
                "width": cw,
                "height": ch,
                "sourceTitle": "奶蛙鼓腮左右咀嚼关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "burp": {
                "file": "burp.webp",
                "animated": True,
                "loopOnce": True,
                "facing": "front",
                "width": bw,
                "height": bh,
                "sourceTitle": "奶蛙腮鼓转满足打嗝关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "chew_burp": {
                "file": "chew_burp.webp",
                "animated": True,
                "facing": "front",
                "width": cw,
                "height": ch,
                "sourceTitle": "奶蛙鼓腮左右咀嚼关键帧动画",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "laugh_outro": {
                "file": "laugh_outro.webp",
                "animated": True,
                "facing": "right",
                "width": lo_w,
                "height": lo_h,
                "sourceTitle": "奶蛙长腿青蛙蹲捧腹大笑退场",
                "sourceUrl": "https://naiwahub.com/zh/memes",
            },
            "run_away": {
                "file": "run_away.webp",
                "animated": True,
                "facing": "right",
                "width": existing_meta["run_away"][0],
                "height": existing_meta["run_away"][1],
                "sourceTitle": "奶蛙向右跑步",
                "sourceUrl": "https://naiwahub.com/zh/memes/dot-naiwa-1991",
            },
            "cancel_retreat": {
                "file": "cancel_retreat.webp",
                "animated": True,
                "facing": "front",
                "width": existing_meta["cancel_retreat"][0],
                "height": existing_meta["cancel_retreat"][1],
                "sourceTitle": "奶蛙低头蹲下后站起",
                "sourceUrl": "https://naiwahub.com/zh/memes/dot-naiwa-2022",
            },
            "file_locked": {
                "file": "file_locked.webp",
                "animated": True,
                "facing": "front",
                "width": existing_meta["file_locked"][0],
                "height": existing_meta["file_locked"][1],
                "sourceTitle": "奶蛙抱头烦恼后垂下双手",
                "sourceUrl": "https://naiwahub.com/zh/memes/dot-naiwa-1987",
            },
        },
        "avatar": {
            "file": "avatar.png",
            "width": 256,
            "height": 256,
            "sourceUrl": "https://naiwahub.com/zh/memes",
        },
    }
    MANIFEST_PATH.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"\nUpdated {MANIFEST_PATH}")

    if args.preview:
        preview_out = Path(os.environ.get("TEMP", "/tmp")) / "naiwahub_hybrid_bright_strip.png"
        zoom_items = [
            ("L1_teeth", laugh_intro_frames[1].crop((90, 20, 250, 150))),
            ("E1_teeth", eat_aligned[1].crop((120, 15, 290, 165))),
            ("E2_teeth", eat_aligned[2].crop((90, 15, 260, 165))),
            ("C3_armhole", burp_aligned[1].crop((0, 110, 180, 310))),
            ("P0_pose", point_img.crop((10, 40, 220, 280))),
        ]
        save_contact_strip(state_samples, avatar_img, zoom_items, preview_out)

    return 0


if __name__ == "__main__":
    sys.exit(main())
