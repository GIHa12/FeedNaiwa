#!/usr/bin/env python3
"""
Fetch and process authentic Naiwa (奶蛙) visual assets from https://naiwahub.com/zh/memes
into crisp transparent sprites (animated WebP / static PNG) + manifest.json for the
"FeedNaiwa (投喂奶蛙)" desktop app.

Usage:
    python scripts/fetch_naiwahub_assets.py
    python scripts/fetch_naiwahub_assets.py --cache-dir path/to/cached/originals
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image

BASE_URL = "https://naiwahub.com"
SOURCE_PAGE = "https://naiwahub.com/zh/memes"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = PROJECT_ROOT / "assets" / "naiwahub"

# Curated, visually verified full-body authentic 3D Naiwa assets from Naiwa Hub
STATE_SPECS: dict[str, dict[str, Any]] = {
    "walk_in": {
        "id": "dot-naiwa-2025",
        "sourceTitle": "奶蛙侧身向右跑",
        "facing": "right",
        "animated": True,
        "output": "walk_in.webp",
        "target_height": 384,
        "duration_scale": 1.0,
        "has_native_smooth_alpha": True,
    },
    "laugh_intro": {
        "id": "dot-naiwa-0330",
        "sourceTitle": "桌宠 · 倾听（经典捧腹仰头大笑）",
        "facing": "left",
        "animated": True,
        "output": "laugh_intro.webp",
        "target_height": 384,
        "duration_scale": 1.0,
        "has_native_smooth_alpha": False,
        "defringe_mode": "dark_gif",
    },
    "point_and_ask": {
        "id": "ghn-naiwa-wallpaper-8543105e5c45",
        "sourceTitle": "奶蛙叉腰指着前方大笑",
        "facing": "right",
        "animated": False,
        "output": "point_and_ask.png",
        "target_height": 512,
        "remove_bg": "studio_white",
        "bg_seed_edges": ("top", "left", "right", "bottom"),
    },
    "eat_swallow": {
        "id": "dot-naiwa-0588",
        "sourceTitle": "奶蛙侧踢（张大嘴吞咽姿态）",
        "facing": "right",
        "animated": False,
        "output": "eat_swallow.png",
        "target_height": 512,
        "remove_bg": "studio_white",
        "bg_seed_edges": ("top", "left", "right", "bottom"),
    },
    "chew_burp": {
        "id": "dot-naiwa-2078",
        "sourceTitle": "奶蛙抬手到嘴边、转头咧嘴笑",
        "facing": "front",
        "animated": True,
        "output": "chew_burp.webp",
        "target_height": 384,
        "duration_scale": 1.0,
        "has_native_smooth_alpha": False,
        "defringe_mode": "light_gif",
    },
    "laugh_outro": {
        "id": "dot-naiwa-0340",
        "sourceTitle": "桌宠 · 捧腹大笑",
        "facing": "front",
        "animated": True,
        "output": "laugh_outro.webp",
        "target_height": 384,
        "duration_scale": 1.0,
        "has_native_smooth_alpha": False,
        "defringe_mode": "dark_gif",
    },
    "run_away": {
        "id": "dot-naiwa-1991",
        "sourceTitle": "奶蛙向右跑步",
        "facing": "right",
        "animated": True,
        "output": "run_away.webp",
        "target_height": 384,
        "duration_scale": 0.68,  # brisk frantic escape sprint
        "has_native_smooth_alpha": False,
        "defringe_mode": "gif_general",
    },
    "cancel_retreat": {
        "id": "dot-naiwa-2022",
        "sourceTitle": "奶蛙低头蹲下后站起",
        "facing": "front",
        "animated": True,
        "output": "cancel_retreat.webp",
        "target_height": 384,
        "duration_scale": 0.62,  # responsive disappointed slump
        "has_native_smooth_alpha": True,
    },
    "file_locked": {
        "id": "dot-naiwa-1987",
        "sourceTitle": "奶蛙抱头烦恼后垂下双手",
        "facing": "front",
        "animated": True,
        "output": "file_locked.webp",
        "target_height": 384,
        "duration_scale": 0.85,
        "has_native_smooth_alpha": False,
        "defringe_mode": "gif_general",
    },
}

AVATAR_SPEC: dict[str, Any] = {
    "id": "dot-naiwa-0053",
    "sourceTitle": "奶蛙抱臂微笑",
    "output": "avatar.png",
    "size": 256,
    "remove_bg": "studio_white",
    "bg_seed_edges": ("top", "left", "right"),  # torso exits bottom edge
}


def fetch_original_bytes(state: str, meme_id: str, cache_dir: Path | None) -> bytes:
    """Load asset bytes from local cache if available, else download from Naiwa Hub."""
    if cache_dir is not None and cache_dir.exists():
        matches = list(cache_dir.glob(f"{state}__{meme_id}.*")) + list(
            cache_dir.glob(f"{meme_id}.*")
        )
        if matches:
            return matches[0].read_bytes()

    url = f"{BASE_URL}/api/download/{meme_id}"
    headers = {"User-Agent": USER_AGENT, "Referer": SOURCE_PAGE}
    last_err: Exception | None = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            if cache_dir is not None:
                cache_dir.mkdir(parents=True, exist_ok=True)
                ct = resp.headers.get("Content-Type", "")
                ext = ".png" if "png" in ct else ".gif" if "gif" in ct else ".webp" if "webp" in ct else ".jpg"
                (cache_dir / f"{state}__{meme_id}{ext}").write_bytes(data)
            return data
        except Exception as exc:
            last_err = exc
            time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"Failed to download {url}: {last_err}")


def remove_studio_white_bg(
    rgb_img: Image.Image,
    seed_edges: tuple[str, ...] = ("top", "left", "right", "bottom"),
    work_max_dim: int = 1200,
) -> Image.Image:
    """
    Remove neutral light-grey / white studio background (including soft floor shadows)
    while preserving Naiwa's warm yellow skin, enclosed cream belly, green eyes, and
    dark brown webbed hands/feet. Uses border-connected neutral segmentation + OpenCV
    GrabCut refinement + edge color decontamination.
    """
    orig_w, orig_h = rgb_img.size
    scale = min(1.0, work_max_dim / max(orig_w, orig_h))
    if scale < 1.0:
        work_img = rgb_img.resize(
            (max(1, round(orig_w * scale)), max(1, round(orig_h * scale))),
            Image.Resampling.LANCZOS,
        )
    else:
        work_img = rgb_img

    rgb = np.array(work_img.convert("RGB"))
    h, w = rgb.shape[:2]
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)

    sat = hsv[:, :, 1].astype(np.float32)
    val = hsv[:, :, 2].astype(np.float32)
    a_ch = lab[:, :, 1].astype(np.float32) - 128.0
    b_ch = lab[:, :, 2].astype(np.float32) - 128.0
    chroma = np.hypot(a_ch, b_ch)

    # Neutral light studio background + subtle neutral floor shadow:
    # Low chroma and reasonably bright (never matches dark brown feet V<125 or yellow body chroma>16).
    is_neutral_bg = ((chroma < 12.0) & (sat < 30.0) & (val > 135.0)) | (
        (chroma < 7.5) & (sat < 18.0) & (val > 115.0)
    )

    # Keep only border-connected components seeded from allowed edges
    num_labels, labels = cv2.connectedComponents(is_neutral_bg.astype(np.uint8), connectivity=4)
    border_labels: set[int] = set()
    if "top" in seed_edges:
        border_labels.update(np.unique(labels[0, :]).tolist())
    if "bottom" in seed_edges:
        border_labels.update(np.unique(labels[h - 1, :]).tolist())
    if "left" in seed_edges:
        border_labels.update(np.unique(labels[:, 0]).tolist())
    if "right" in seed_edges:
        border_labels.update(np.unique(labels[:, w - 1]).tolist())
    border_labels.discard(0)

    coarse_bg = np.isin(labels, list(border_labels))
    coarse_fg = ~coarse_bg

    # Build GrabCut trimap: erode sure-bg & sure-fg, leave transition band as probable
    k_bg = max(5, int(round(min(h, w) * 0.012)) | 1)
    k_fg = max(7, int(round(min(h, w) * 0.018)) | 1)
    ker_bg = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bg, k_bg))
    ker_fg = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_fg, k_fg))

    sure_bg = cv2.erode(coarse_bg.astype(np.uint8), ker_bg) > 0
    sure_fg = cv2.erode(coarse_fg.astype(np.uint8), ker_fg) > 0

    # Extra safeguard: dark floor shadow directly touching feet can be slightly low-V neutral;
    # keep it as probable bg rather than sure_fg so GrabCut trims floor shadow cleanly.
    floor_shadow_like = (chroma < 10.5) & (val > 88.0) & (val < 215.0) & (
        np.arange(h)[:, None] > int(h * 0.78)
    )
    sure_fg = sure_fg & (~floor_shadow_like)

    gc_mask = np.full((h, w), cv2.GC_PR_FGD, dtype=np.uint8)
    gc_mask[coarse_bg] = cv2.GC_PR_BGD
    gc_mask[sure_bg] = cv2.GC_BGD
    gc_mask[sure_fg] = cv2.GC_FGD

    bgd_model = np.zeros((1, 65), np.float64)
    fgd_model = np.zeros((1, 65), np.float64)
    cv2.grabCut(bgr, gc_mask, None, bgd_model, fgd_model, 5, cv2.GC_INIT_WITH_MASK)

    fg_bin = ((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD)).astype(np.uint8)

    # Trim residual light/neutral studio floor shadow nubs at the bottom rim around the feet
    if "bottom" in seed_edges:
        bottom_band = np.arange(h)[:, None] > int(h * 0.85)
        ker5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        fg_rim_bot = (fg_bin - cv2.erode(fg_bin, ker5)) > 0
        floor_nub = bottom_band & fg_rim_bot & (chroma < 10.0) & (val > 95.0)
        fg_bin[floor_nub] = 0

    # Keep only the largest foreground connected component (Naiwa himself, drop stray specks)
    n_fg, fg_labels, stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    if n_fg > 1:
        largest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        fg_bin = (fg_labels == largest).astype(np.uint8)

    # Fill any tiny interior holes completely surrounded by Naiwa
    inv = 1 - fg_bin
    n_inv, inv_labels = cv2.connectedComponents(inv, connectivity=4)
    inv_border: set[int] = set()
    inv_border.update(np.unique(inv_labels[0, :]).tolist())
    inv_border.update(np.unique(inv_labels[h - 1, :]).tolist())
    inv_border.update(np.unique(inv_labels[:, 0]).tolist())
    inv_border.update(np.unique(inv_labels[:, w - 1]).tolist())
    inv_border.discard(0)
    fg_bin = (~np.isin(inv_labels, list(inv_border))).astype(np.uint8)

    # Slightly pull inward by ~1px where neutral bright background bled into the rim,
    # then create smooth anti-aliased alpha edge and decontaminate rim RGB color.
    ker3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    rim = (fg_bin - cv2.erode(fg_bin, ker3)) > 0
    bright_neutral_rim = rim & (chroma < 12.0) & (val > 175.0)
    fg_bin[bright_neutral_rim] = 0

    alpha_f = fg_bin.astype(np.float32) * 255.0
    # Slight subpixel shrink + smooth feather for crisp anti-aliased edges without white halo
    alpha_blur = cv2.GaussianBlur(alpha_f, (0, 0), sigmaX=0.95, sigmaY=0.95)
    # Remap so interior stays 255 and outer fringe fades smoothly without inflating outward
    alpha_clean = np.clip((alpha_blur - 32.0) * (255.0 / (228.0 - 32.0)), 0.0, 255.0).astype(
        np.uint8
    )

    # Decontaminate edge pixels by replacing RGB of semi-transparent edge pixels with
    # nearest fully-opaque interior foreground color (eliminates white/grey rim on dark wallpapers)
    solid_fg = (alpha_clean >= 245).astype(np.uint8)
    edge_zone = (alpha_clean > 0) & (alpha_clean < 245)
    out_rgb = rgb.copy()
    if np.any(edge_zone) and np.any(solid_fg):
        # Distance transform with nearest-neighbor labels from solid interior
        _, nearest_idx = cv2.distanceTransformWithLabels(
            1 - solid_fg, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        # Map pixel labels back to coordinates of solid_fg pixels
        solid_coords = np.argwhere(solid_fg > 0)
        # OpenCV labels are 1-indexed in row-major order of zero-pixels of (1 - solid_fg)
        ys_e, xs_e = np.where(edge_zone)
        lbls = nearest_idx[ys_e, xs_e] - 1
        valid = (lbls >= 0) & (lbls < len(solid_coords))
        ys_e, xs_e, lbls = ys_e[valid], xs_e[valid], lbls[valid]
        src_coords = solid_coords[lbls]
        # Blend edge color toward clean interior foreground color
        w_decon = 1.0 - (alpha_clean[ys_e, xs_e].astype(np.float32) / 255.0)
        w_decon = np.clip(w_decon * 1.15, 0.25, 1.0)[:, None]
        orig_c = out_rgb[ys_e, xs_e].astype(np.float32)
        fg_c = rgb[src_coords[:, 0], src_coords[:, 1]].astype(np.float32)
        out_rgb[ys_e, xs_e] = np.clip(orig_c * (1.0 - w_decon) + fg_c * w_decon, 0, 255).astype(
            np.uint8
        )

    # Zero out RGB for fully transparent pixels for clean compression
    out_rgb[alpha_clean == 0] = 0
    rgba = np.dstack([out_rgb, alpha_clean])
    return Image.fromarray(rgba, mode="RGBA")


def defringe_gif_frame(rgba_img: Image.Image, mode: str) -> Image.Image:
    """
    Clean 1-bit GIF alpha edges: remove matte fringe artifacts (stray white/grey/pink/black
    border pixels from GIF quantization) and add subtle 0.7px anti-aliased edge smoothing +
    interior color pull so the sprite looks crisp on both dark and light desktop wallpapers.
    """
    arr = np.array(rgba_img.convert("RGBA"))
    rgb = arr[:, :, :3].copy()
    alpha = arr[:, :, 3].copy()

    fg = (alpha > 127).astype(np.uint8)
    ker3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    eroded1 = cv2.erode(fg, ker3)
    outer_1px = (fg - eroded1) > 0

    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    h_ch = hsv[:, :, 0]
    s_ch = hsv[:, :, 1]
    v_ch = hsv[:, :, 2]

    # Identify obvious 1px GIF matte artifacts on the outer silhouette only
    is_magenta_pink = ((h_ch >= 135) | (h_ch <= 5)) & (s_ch > 45) & (v_ch > 80)
    is_white_fringe = (s_ch < 35) & (v_ch > 210)
    is_grey_fringe = (s_ch < 28) & (v_ch > 155)
    is_black_speck = (v_ch < 22) & (s_ch < 50)

    drop_mask = np.zeros_like(outer_1px)
    if mode == "light_gif":
        drop_mask = outer_1px & (is_white_fringe | is_grey_fringe | is_magenta_pink)
    elif mode == "dark_gif":
        drop_mask = outer_1px & (is_black_speck | is_magenta_pink | is_white_fringe)
    else:  # gif_general: trim 1px dithered halo completely and pull clean interior color
        drop_mask = outer_1px

    fg[drop_mask] = 0

    # Remove tiny isolated 1-3px detached dust specks floating outside Naiwa
    n_cc, cc_labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    for lbl in range(1, n_cc):
        if stats[lbl, cv2.CC_STAT_AREA] < 16:
            fg[cc_labels == lbl] = 0

    # Soften the 1-bit edge slightly with a tight Gaussian blur + color pull from interior
    alpha_f = fg.astype(np.float32) * 255.0
    sigma = 0.85 if mode == "gif_general" else 0.65
    alpha_blur = cv2.GaussianBlur(alpha_f, (0, 0), sigmaX=sigma, sigmaY=sigma)
    alpha_clean = np.clip((alpha_blur - 32.0) * (255.0 / (232.0 - 32.0)), 0.0, 255.0).astype(
        np.uint8
    )

    # Pull interior color from 2px deeper for gif_general so zero dither tint leaks to rim
    solid_fg = (alpha_clean >= 248).astype(np.uint8)
    if mode == "gif_general":
        solid_fg = cv2.erode(solid_fg, ker3)
    edge_zone = (alpha_clean > 0) & (solid_fg == 0)
    if np.any(edge_zone) and np.any(solid_fg):
        _, nearest_idx = cv2.distanceTransformWithLabels(
            1 - solid_fg, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        solid_coords = np.argwhere(solid_fg > 0)
        ys_e, xs_e = np.where(edge_zone)
        lbls = nearest_idx[ys_e, xs_e] - 1
        valid = (lbls >= 0) & (lbls < len(solid_coords))
        ys_e, xs_e, lbls = ys_e[valid], xs_e[valid], lbls[valid]
        src_coords = solid_coords[lbls]
        rgb[ys_e, xs_e] = rgb[src_coords[:, 0], src_coords[:, 1]]

    rgb[alpha_clean == 0] = 0
    return Image.fromarray(np.dstack([rgb, alpha_clean]), mode="RGBA")


def crop_and_scale_frames(
    frames: list[Image.Image],
    target_height: int,
    pad_ratio: float = 0.04,
) -> list[Image.Image]:
    """
    Compute union opaque bounding box across all frames, crop tightly with uniform padding
    (so feet stay consistently grounded across all states), and resize cleanly to target_height.
    """
    w0, h0 = frames[0].size
    x0, y0, x1, y1 = w0, h0, 0, 0
    for fr in frames:
        a = np.array(fr.getchannel("A"))
        ys, xs = np.where(a > 12)
        if len(xs):
            x0 = min(x0, int(xs.min()))
            y0 = min(y0, int(ys.min()))
            x1 = max(x1, int(xs.max()))
            y1 = max(y1, int(ys.max()))

    if x1 <= x0 or y1 <= y0:
        x0, y0, x1, y1 = 0, 0, w0 - 1, h0 - 1

    bw = x1 - x0 + 1
    bh = y1 - y0 + 1

    inner_h = round(target_height * (1.0 - 2.0 * pad_ratio))
    scale = inner_h / bh
    inner_w = max(1, round(bw * scale))
    pad_y = round(target_height * pad_ratio)
    pad_x = max(pad_y, round(inner_w * pad_ratio))
    out_w = inner_w + 2 * pad_x
    # Keep even dimensions for clean WebP encoding
    if out_w % 2 == 1:
        out_w += 1
    out_h = target_height
    if out_h % 2 == 1:
        out_h += 1

    paste_x = (out_w - inner_w) // 2
    paste_y = out_h - pad_y - inner_h  # feet grounded cleanly at bottom padding line

    out_frames: list[Image.Image] = []
    interp_rgb = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
    interp_alpha = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    for fr in frames:
        cropped = fr.crop((x0, y0, x1 + 1, y1 + 1))
        # Premultiplied-alpha resize avoids dark/white fringes, while bilinear/area alpha
        # avoids Lanczos ringing oscillations inside the solid body and background.
        arr = np.array(cropped, dtype=np.float32)
        a = arr[:, :, 3:4] / 255.0
        premul_rgb = arr[:, :, :3] * a
        resized_premul_rgb = cv2.resize(
            premul_rgb, (inner_w, inner_h), interpolation=interp_rgb
        )
        ra = cv2.resize(
            arr[:, :, 3], (inner_w, inner_h), interpolation=interp_alpha
        )[:, :, None]
        ra = np.clip(ra, 0.0, 255.0)
        # Snap clean interior & exterior to exact 255 / 0 (zero alpha ringing)
        ra[ra >= 251.0] = 255.0
        ra[ra <= 4.0] = 0.0
        denom = np.maximum(ra / 255.0, 1e-4)
        unpremul_rgb = np.where(
            ra > 0.0,
            np.clip(resized_premul_rgb / denom, 0.0, 255.0),
            0.0,
        )
        resized_rgba = np.concatenate([unpremul_rgb, ra], axis=2).astype(np.uint8)
        canvas = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
        canvas.paste(Image.fromarray(resized_rgba, mode="RGBA"), (paste_x, paste_y))
        out_frames.append(canvas)

    return out_frames


def process_state(
    state: str, spec: dict[str, Any], cache_dir: Path | None
) -> dict[str, Any]:
    meme_id = spec["id"]
    raw_bytes = fetch_original_bytes(state, meme_id, cache_dir)
    im = Image.open(io.BytesIO(raw_bytes))

    n_frames = getattr(im, "n_frames", 1)
    animated = bool(spec.get("animated", False)) and n_frames > 1

    frames: list[Image.Image] = []
    durations: list[int] = []

    if animated:
        dur_scale = float(spec.get("duration_scale", 1.0))
        for fi in range(n_frames):
            im.seek(fi)
            raw_dur = im.info.get("duration", 100)
            dur = max(40, int(round((raw_dur if raw_dur and raw_dur > 0 else 100) * dur_scale)))
            durations.append(dur)
            fr = im.convert("RGBA")
            if not spec.get("has_native_smooth_alpha", False):
                fr = defringe_gif_frame(fr, spec.get("defringe_mode", "gif_general"))
            frames.append(fr)
    else:
        im.seek(0)
        if spec.get("remove_bg") == "studio_white":
            fr = remove_studio_white_bg(
                im.convert("RGB"),
                seed_edges=spec.get("bg_seed_edges", ("top", "left", "right", "bottom")),
            )
        else:
            fr = im.convert("RGBA")
        frames.append(fr)

    frames = crop_and_scale_frames(frames, target_height=int(spec["target_height"]))
    out_file = OUT_DIR / spec["output"]

    if animated:
        frames[0].save(
            out_file,
            format="WEBP",
            save_all=True,
            append_images=frames[1:],
            duration=durations,
            loop=0,
            lossless=False,
            quality=92,
            alpha_quality=100,
            method=6,
            exact=True,
        )
    else:
        frames[0].save(out_file, format="PNG", optimize=True)

    w, h = frames[0].size
    print(
        f"  [{state:14s}] {meme_id:32s} -> {spec['output']:18s} "
        f"{w:3d}x{h:3d} animated={str(animated):5s} f={len(frames):2d} "
        f"facing={spec['facing']:5s} ({out_file.stat().st_size:,}B)"
    )

    return {
        "file": spec["output"],
        "animated": animated,
        "facing": spec["facing"],
        "width": w,
        "height": h,
        "sourceTitle": spec["sourceTitle"],
        "sourceUrl": f"{SOURCE_PAGE}/{meme_id}",
    }


def process_avatar(spec: dict[str, Any], cache_dir: Path | None) -> dict[str, Any]:
    meme_id = spec["id"]
    raw_bytes = fetch_original_bytes("avatar", meme_id, cache_dir)
    im = Image.open(io.BytesIO(raw_bytes))

    cutout = remove_studio_white_bg(
        im.convert("RGB"),
        seed_edges=spec.get("bg_seed_edges", ("top", "left", "right")),
    )

    # Crop tight around opaque bounds and place cleanly into 256x256 square
    # (anchored cleanly at bottom since portrait torso meets bottom edge)
    a = np.array(cutout.getchannel("A"))
    ys, xs = np.where(a > 12)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    cropped = cutout.crop((x0, y0, x1 + 1, y1 + 1))

    size = int(spec["size"])
    pad_top = round(size * 0.05)
    max_w = round(size * 0.92)
    max_h = size - pad_top
    scale = min(max_w / cropped.width, max_h / cropped.height)
    nw = max(1, round(cropped.width * scale))
    nh = max(1, round(cropped.height * scale))
    resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.paste(resized, ((size - nw) // 2, size - nh), resized)

    # Apply subtle bottom corner rounding / soft vignette on the very bottom 6px so portrait
    # terminates gracefully on any taskbar or tray background
    arr = np.array(canvas)
    for row_from_bot in range(6):
        y = size - 1 - row_from_bot
        factor = (row_from_bot + 1) / 6.0
        arr[y, :, 3] = (arr[y, :, 3].astype(np.float32) * factor).astype(np.uint8)
    canvas = Image.fromarray(arr, mode="RGBA")

    out_file = OUT_DIR / spec["output"]
    canvas.save(out_file, format="PNG", optimize=True)
    print(
        f"  [{'avatar':14s}] {meme_id:32s} -> {spec['output']:18s} "
        f"{size:3d}x{size:3d} ({out_file.stat().st_size:,}B)"
    )

    return {
        "file": spec["output"],
        "width": size,
        "height": size,
        "sourceUrl": f"{SOURCE_PAGE}/{meme_id}",
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Fetch and process authentic transparent Naiwa assets from naiwahub.com"
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=None,
        help="Optional directory to read/write cached original downloads.",
    )
    args = parser.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Processing Naiwa Hub assets into {OUT_DIR} ...")

    manifest: dict[str, Any] = {
        "source": SOURCE_PAGE,
        "states": {},
        "avatar": {},
    }

    for state, spec in STATE_SPECS.items():
        manifest["states"][state] = process_state(state, spec, args.cache_dir)

    manifest["avatar"] = process_avatar(AVATAR_SPEC, args.cache_dir)

    manifest_path = OUT_DIR / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Wrote {manifest_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
