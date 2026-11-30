#!/usr/bin/env python3
"""Build long-legged laugh_intro, laugh_outro, chew, chew_burp, burp WebPs + manifest update."""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

SCRIPTS_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS_DIR))

from build_hybrid_bright_sprites import (  # noqa: E402
    COLOR_PROFILES,
    ColorProfile,
    FOOT_BASELINE_RATIO,
    MANIFEST_PATH,
    OUT_DIR,
    TARGET_HEIGHT,
    assemble_aligned_frames,
    harmonize_bright_golden_rgba,
    log_yellow_stats,
    matte_white_bg_quadrant,
    measure_character,
    premul_scale,
    save_animated_webp,
    slice_2x2,
)

SCRATCH_IN = Path(
    r"C:\Users\Glaoy\.gemini\antigravity\brain\07f58aff-62e6-40b1-b014-24503f49e55b\scratch\inputs"
)
LAUGH_MP4 = SCRATCH_IN / "laugh.mp4"
SHEET_A = SCRATCH_IN / "sheet_a.jpg"
SHEET_C = SCRATCH_IN / "sheet_c.jpg"

VIDEO_REF_H = 1229.0
VIDEO_REF_Y1 = 1391.0
VIDEO_SCALE = (TARGET_HEIGHT * 0.92) / VIDEO_REF_H
VIDEO_PROFILE = ColorProfile(gamma=0.68, shadow_lift=0.105, delta_a=-6.2, b_scale=1.14)
CROTCH_YS = [421, 428, 414, 414]


def yellow_lab_mean(img: Image.Image) -> np.ndarray:
    arr = np.array(img.convert("RGBA"))
    fg = arr[arr[:, :, 3] > 200, :3]
    bgr = fg[:, ::-1].reshape(-1, 1, 3)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).reshape(-1, 3).astype(np.float32)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).reshape(-1, 3).astype(np.float32)
    ym = (hsv[:, 0] >= 12) & (hsv[:, 0] <= 34) & (hsv[:, 1] >= 70) & (hsv[:, 2] >= 120)
    return lab[ym].mean(axis=0) if np.any(ym) else lab.mean(axis=0)


def shift_yellow_lab(img: Image.Image, delta_lab: np.ndarray) -> Image.Image:
    arr = np.array(img.convert("RGBA"))
    alpha = arr[:, :, 3]
    fg = alpha > 0
    lab = cv2.cvtColor(arr[:, :, :3], cv2.COLOR_RGB2LAB).astype(np.float32)
    L, a, b = lab[:, :, 0], lab[:, :, 1], lab[:, :, 2]
    da, db = a - 128.0, b - 128.0
    chroma = np.sqrt(da * da + db * db)
    hue = np.degrees(np.arctan2(db, da))
    w = (
        np.clip((L - 40.0) / 40.0, 0.0, 1.0)
        * np.clip((chroma - 14.0) / 16.0, 0.0, 1.0)
        * np.clip((hue - 56.0) / 14.0, 0.0, 1.0)
        * (1.0 - np.clip((hue - 98.0) / 14.0, 0.0, 1.0))
    )
    lab[:, :, 0] = np.clip(L + delta_lab[0] * w, 0.0, 255.0)
    lab[:, :, 1] = np.clip(a + delta_lab[1] * w, 0.0, 255.0)
    lab[:, :, 2] = np.clip(b + delta_lab[2] * w, 0.0, 255.0)
    rgb_out = cv2.cvtColor(lab.astype(np.uint8), cv2.COLOR_LAB2RGB)
    out = np.empty_like(arr)
    out[:, :, :3] = np.where(fg[:, :, None], rgb_out, 0)
    out[:, :, 3] = alpha
    return Image.fromarray(out, mode="RGBA")


def matte_video_frame(rgb: np.ndarray) -> Image.Image:
    """Border flood-fill white + floor shadow removal with white-unmixed edges."""
    pad = 16
    h, w = rgb.shape[:2]
    corners = np.concatenate(
        [rgb[:24, :24].reshape(-1, 3), rgb[:24, -24:].reshape(-1, 3)], axis=0
    )
    bg_rgb = np.median(corners, axis=0).astype(np.float32)
    padded = np.full((h + 2 * pad, w + 2 * pad, 3), np.round(bg_rgb).astype(np.uint8), dtype=np.uint8)
    padded[pad : pad + h, pad : pad + w] = rgb

    hsv = cv2.cvtColor(padded, cv2.COLOR_RGB2HSV)
    s, v = hsv[:, :, 1], hsv[:, :, 2]
    bg_cand = (s < 34) & (v > 192)
    floor_row = pad + 1275
    bg_cand[floor_row:, :] |= (s[floor_row:, :] < 68) & (v[floor_row:, :] > 172)

    n_lbl, labels, stats, _ = cv2.connectedComponentsWithStats(bg_cand.astype(np.uint8), connectivity=4)
    outer_lbl = int(labels[0, 0])
    bg_mask = labels == outer_lbl

    # Clear enclosed white gaps between limbs/legs while strictly protecting white teeth in dark mouth.
    lab = cv2.cvtColor(padded, cv2.COLOR_RGB2LAB)
    rker = np.ones((9, 9), np.uint8)
    big_lbls = np.where(stats[:, cv2.CC_STAT_AREA] >= 150)[0]
    for lbl in big_lbls:
        if lbl == 0 or lbl == outer_lbl:
            continue
        x0, y0 = int(stats[lbl, cv2.CC_STAT_LEFT]), int(stats[lbl, cv2.CC_STAT_TOP])
        bw, bh = int(stats[lbl, cv2.CC_STAT_WIDTH]), int(stats[lbl, cv2.CC_STAT_HEIGHT])
        y1, x1 = min(padded.shape[0], y0 + bh + 6), min(padded.shape[1], x0 + bw + 6)
        y0b, x0b = max(0, y0 - 6), max(0, x0 - 6)
        sub_c = labels[y0b:y1, x0b:x1] == lbl
        if float(v[y0b:y1, x0b:x1][sub_c].mean()) < 228.0 or float(s[y0b:y1, x0b:x1][sub_c].mean()) > 26.0:
            continue
        cu8 = sub_c.astype(np.uint8)
        ring = (cv2.dilate(cu8, rker) - cu8) > 0
        slab = lab[y0b:y1, x0b:x1]
        if float(slab[:, :, 2][ring].mean()) > 136.0 and float(slab[:, :, 0][ring].mean()) > 125.0 and float(slab[:, :, 1][ring].mean()) < 144.0:
            bg_mask[y0b:y1, x0b:x1] |= sub_c

    fg_bin = (~bg_mask).astype(np.uint8)
    n_fg, fg_l, fg_s, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    if n_fg > 1:
        fg_bin = (fg_l == (1 + int(np.argmax(fg_s[1:, cv2.CC_STAT_AREA])))).astype(np.uint8)

    ker3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    ker5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    sure_fg = cv2.erode(fg_bin, ker5)
    edge_band = (cv2.dilate(fg_bin, ker3) > 0) & (sure_fg == 0)

    rgb_f = padded.astype(np.float32)
    alpha = np.where(sure_fg > 0, 255.0, 0.0).astype(np.float32)
    out_rgb = rgb_f.copy()

    if np.any(edge_band) and np.any(sure_fg > 0):
        _, nidx = cv2.distanceTransformWithLabels(1 - sure_fg, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        solid = np.argwhere(sure_fg > 0)
        ys_e, xs_e = np.where(edge_band)
        lbls = nidx[ys_e, xs_e] - 1
        ok = (lbls >= 0) & (lbls < len(solid))
        ys_e, xs_e, lbls = ys_e[ok], xs_e[ok], lbls[ok]
        src = solid[lbls]
        c_obs, c_fg = rgb_f[ys_e, xs_e], rgb_f[src[:, 0], src[:, 1]]
        w_fg, w_obs = bg_rgb - c_fg, bg_rgb - c_obs
        denom = np.sum(w_fg * w_fg, axis=1)
        est_a = np.where(denom > 25.0, np.sum(w_obs * w_fg, axis=1) / np.maximum(denom, 1e-4), 1.0)
        est_a = np.clip((est_a - 0.05) / 0.90, 0.0, 1.0)
        in_fg = fg_bin[ys_e, xs_e] > 0
        est_a = np.where(in_fg, est_a, np.where(est_a > 0.16, est_a * 0.72, 0.0))
        alpha[ys_e, xs_e] = est_a * 255.0
        out_rgb[ys_e, xs_e] = c_fg

    alpha = np.where(edge_band, cv2.GaussianBlur(alpha, (0, 0), sigmaX=0.55, sigmaY=0.55), alpha)
    alpha[alpha >= 250.0] = 255.0
    alpha[alpha <= 5.0] = 0.0
    out_rgb[alpha == 0.0] = 0.0
    rgba = np.dstack([np.clip(out_rgb, 0, 255).astype(np.uint8), np.clip(alpha, 0, 255).astype(np.uint8)])
    return Image.fromarray(rgba[pad : pad + h, pad : pad + w], mode="RGBA")


def build_video_clip(mp4_path: Path, start_s: float, end_s: float, name: str) -> list[Image.Image]:
    cap = cv2.VideoCapture(str(mp4_path))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n_frames = int(round((end_s - start_s) * 12.0))
    targets = [int(round((start_s + i / 12.0) * fps)) for i in range(n_frames)]
    raw_rgba: list[Image.Image] = []
    stats: list[tuple[int, int, int, int, float]] = []

    cap.set(cv2.CAP_PROP_POS_FRAMES, targets[0])
    cur_idx = targets[0]
    for tgt in targets:
        while cur_idx < tgt:
            cap.grab()
            cur_idx += 1
        ok, bgr = cap.read()
        cur_idx += 1
        if not ok:
            break
        matted = matte_video_frame(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        harm = harmonize_bright_golden_rgba(matted, VIDEO_PROFILE)
        a = np.array(harm.getchannel("A"))
        ys, xs = np.where(a > 12)
        y1 = int(ys.max())
        foot_xs = xs[ys >= y1 - 120]
        fx = float(np.median(foot_xs)) if len(foot_xs) else 0.5 * (int(xs.min()) + int(xs.max()))
        stats.append((int(xs.min()), int(ys.min()), int(xs.max()), y1, fx))
        raw_rgba.append(harm)
    cap.release()

    ux0 = min(s[0] for s in stats)
    uy0 = min(s[1] for s in stats)
    ux1 = max(s[2] for s in stats)
    uy1 = max(max(s[3] for s in stats), int(VIDEO_REF_Y1))
    y1s = [s[3] for s in stats]
    cx_ref = float(np.median([s[4] for s in stats]))
    y1_ref = float(np.median(y1s))
    print(f"  [{name}] {len(raw_rgba)}f y1=[{min(y1s)}..{max(y1s)}] med={y1_ref:.1f} cx={cx_ref:.1f}")

    pad_x = 12
    left_s = (cx_ref - ux0) * VIDEO_SCALE
    right_s = (ux1 - cx_ref) * VIDEO_SCALE
    cw = int(np.ceil(left_s + right_s + 2 * pad_x))
    cw += cw % 2
    anchor_x = pad_x + left_s
    foot_y = round(TARGET_HEIGHT * FOOT_BASELINE_RATIO)

    out: list[Image.Image] = []
    for fr in raw_rgba:
        cropped = fr.crop((ux0, uy0, ux1 + 1, uy1 + 1))
        scaled = premul_scale(cropped, VIDEO_SCALE)
        px = int(round(anchor_x - (cx_ref - ux0) * VIDEO_SCALE))
        py = int(round(foot_y - (y1_ref - uy0) * VIDEO_SCALE))
        canvas = Image.new("RGBA", (cw, TARGET_HEIGHT), (0, 0, 0, 0))
        canvas.paste(scaled, (px, py), scaled)
        out.append(canvas)
    return out


def graft_long_legs(
    c_img: Image.Image, a0_img: Image.Image, crotch_y: int, leg_y_scale: float = 1.0
) -> Image.Image:
    """Seamlessly graft A0 long tapered legs (y>=342) onto C_i below lower belly."""
    c_arr = np.array(c_img, dtype=np.float32)
    a_arr = np.array(a0_img, dtype=np.float32)
    donor_raw = a_arr[342:496, :, :].copy()

    if abs(leg_y_scale - 1.0) > 1e-4:
        dh, dw = donor_raw.shape[:2]
        nh = max(1, round(dh * leg_y_scale))
        pm = donor_raw[:, :, :3] * (donor_raw[:, :, 3:4] / 255.0)
        r_pm = cv2.resize(pm, (dw, nh), interpolation=cv2.INTER_AREA)
        r_a = np.clip(cv2.resize(donor_raw[:, :, 3], (dw, nh), interpolation=cv2.INTER_AREA), 0, 255)
        r_a[r_a <= 4.0] = 0.0
        r_rgb = np.where(r_a[:, :, None] > 0, np.clip(r_pm / np.maximum(r_a[:, :, None] / 255.0, 1e-4), 0, 255), 0)
        donor_raw = np.dstack([r_rgb, r_a])

    y_splice = crotch_y - 26
    blend_h = 24
    dh, dw = donor_raw.shape[:2]

    def row_span(arr: np.ndarray, y: int) -> tuple[float, float] | None:
        xs = np.where(arr[y, :, 3] > 128)[0]
        return (float(xs[0]), float(xs[-1])) if len(xs) >= 10 else None

    c_spans = [row_span(c_arr, y) for y in range(y_splice, y_splice + blend_h)]
    d_spans = [row_span(donor_raw, dy) for dy in range(blend_h)]
    valid_c = [s for s in c_spans[:14] if s is not None]
    valid_d = [s for s in d_spans[:14] if s is not None]
    cx_tgt = float(np.median([0.5 * (s[0] + s[1]) for s in valid_c]))
    cx_don = float(np.median([0.5 * (s[0] + s[1]) for s in valid_d]))
    sx_base = float(np.median([s[1] - s[0] for s in valid_c])) / max(
        float(np.median([s[1] - s[0] for s in valid_d])), 1.0
    )

    # Smooth row-wise horizontal warp so silhouette has zero step across the 24px blend band.
    xs_grid = np.arange(dw, dtype=np.float32)
    map_x = np.empty((dh, dw), dtype=np.float32)
    map_y = np.repeat(np.arange(dh, dtype=np.float32)[:, None], dw, axis=1)
    for dy in range(dh):
        t_relax = 0.5 * (1.0 - np.cos(np.pi * min(dy, 36) / 36.0))
        cs = c_spans[dy] if dy < blend_h else None
        ds = d_spans[dy] if dy < blend_h else None
        if cs is not None and ds is not None and (ds[1] - ds[0]) > 20:
            cx_row = (1.0 - t_relax) * (0.5 * (cs[0] + cs[1])) + t_relax * cx_tgt
            sx_row = (1.0 - t_relax) * ((cs[1] - cs[0]) / (ds[1] - ds[0])) + t_relax * sx_base
            cd_row = (1.0 - t_relax) * (0.5 * (ds[0] + ds[1])) + t_relax * cx_don
        else:
            cx_row, sx_row, cd_row = cx_tgt, sx_base, cx_don
        map_x[dy] = (xs_grid - cx_row) / max(sx_row, 0.5) + cd_row

    don_pm = np.dstack([donor_raw[:, :, :3] * (donor_raw[:, :, 3:4] / 255.0), donor_raw[:, :, 3]])
    warped_pm = cv2.remap(don_pm, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    wa = np.clip(warped_pm[:, :, 3:4], 0.0, 255.0)
    w_rgb = np.where(wa > 4.0, np.clip(warped_pm[:, :, :3] / np.maximum(wa / 255.0, 1e-4), 0, 255), 0)

    # Gentle decaying LAB seam-match right at the splice line for invisible hip transition.
    c_band = c_arr[y_splice - 4 : y_splice + 8]
    c_lab = cv2.cvtColor(c_band[:, :, :3].astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    d_lab = cv2.cvtColor(w_rgb[:12].astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
    cm = c_band[:, :, 3] > 200
    dm = wa[:12, :, 0] > 200
    if np.any(cm) and np.any(dm):
        diff = c_lab[cm].mean(axis=0) - d_lab[dm].mean(axis=0)
        full_dlab = cv2.cvtColor(w_rgb.astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)
        decay = (0.5 * (1.0 + np.cos(np.pi * np.minimum(np.arange(dh), 44) / 44.0)))[:, None, None]
        full_dlab = np.clip(full_dlab + diff[None, None, :] * decay, 0.0, 255.0)
        w_rgb = cv2.cvtColor(full_dlab.astype(np.uint8), cv2.COLOR_LAB2RGB).astype(np.float32)
        w_rgb[wa[:, :, 0] <= 4.0] = 0.0

    canvas = np.zeros((max(640, y_splice + dh + 16), dw, 4), dtype=np.float32)
    canvas[:y_splice] = c_arr[:y_splice]
    for dy in range(blend_h):
        y = y_splice + dy
        t = 0.5 * (1.0 - np.cos(np.pi * (dy + 0.5) / blend_h))
        ca, da = c_arr[y, :, 3:4] / 255.0, wa[dy] / 255.0
        out_a = (1.0 - t) * ca + t * da
        out_pm = (1.0 - t) * (c_arr[y, :, :3] * ca) + t * (w_rgb[dy] * da)
        out_rgb = np.where(out_a > 0.015, np.clip(out_pm / np.maximum(out_a, 1e-4), 0, 255), 0)
        canvas[y, :, :3] = out_rgb
        canvas[y, :, 3:4] = np.clip(out_a * 255.0, 0.0, 255.0)
    canvas[y_splice + blend_h : y_splice + dh, :, :3] = w_rgb[blend_h:]
    canvas[y_splice + blend_h : y_splice + dh, :, 3:4] = wa[blend_h:]
    return Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), mode="RGBA")


def save_verify_strip(items: list[tuple[str, Image.Image]], out_path: Path) -> None:
    pad, lbl_h = 10, 22
    row_h = TARGET_HEIGHT + lbl_h
    tw = sum(im.width + pad for _, im in items) + pad
    canvas = Image.new("RGBA", (tw, row_h * 2 + 20), (22, 32, 48, 255))
    canvas.paste(Image.new("RGBA", (tw, row_h + 10), (248, 250, 252, 255)), (0, row_h + 10))
    draw = ImageDraw.Draw(canvas)
    fy = round(TARGET_HEIGHT * FOOT_BASELINE_RATIO)
    draw.line([(0, lbl_h + fy), (tw, lbl_h + fy)], fill=(56, 189, 248, 110), width=1)
    draw.line([(0, row_h + 10 + lbl_h + fy), (tw, row_h + 10 + lbl_h + fy)], fill=(99, 102, 241, 110), width=1)
    x = pad
    for name, im in items:
        draw.text((x + 4, 4), name, fill=(226, 232, 240, 255))
        canvas.alpha_composite(im, (x, lbl_h))
        draw.text((x + 4, row_h + 14), name, fill=(30, 41, 59, 255))
        canvas.alpha_composite(im, (x, row_h + 10 + lbl_h))
        x += im.width + pad
    canvas.convert("RGB").save(out_path)
    print(f"Saved verify strip: {out_path}")


def main() -> int:
    print("1) Building laugh_intro & laugh_outro from video...")
    li_frames = build_video_clip(LAUGH_MP4, 1.85, 4.35, "laugh_intro")
    lo_frames = build_video_clip(LAUGH_MP4, 9.65, 11.38, "laugh_outro")
    li_w, li_h, li_lp, li_d = save_animated_webp(li_frames, [83] * len(li_frames), 0, OUT_DIR / "laugh_intro.webp")
    lo_w, lo_h, lo_lp, lo_d = save_animated_webp(lo_frames, [83] * len(lo_frames), 0, OUT_DIR / "laugh_outro.webp")
    print(f"  laugh_intro: {li_w}x{li_h} {len(li_d)}f loop={li_lp} ({(OUT_DIR/'laugh_intro.webp').stat().st_size:,}B)")
    print(f"  laugh_outro: {lo_w}x{lo_h} {len(lo_d)}f loop={lo_lp} ({(OUT_DIR/'laugh_outro.webp').stat().st_size:,}B)")

    print("2) Matting A0 + C0..C3 and grafting long legs...")
    a0 = harmonize_bright_golden_rgba(matte_white_bg_quadrant(slice_2x2(SHEET_A)[3], "A0"), COLOR_PROFILES["emotion"])
    a0_lab = yellow_lab_mean(a0)
    c_raw = [
        harmonize_bright_golden_rgba(matte_white_bg_quadrant(q, f"C{i}"), COLOR_PROFILES["chew"])
        for i, q in enumerate(slice_2x2(SHEET_C))
    ]
    c_matched = [shift_yellow_lab(ci, a0_lab - yellow_lab_mean(ci)) for ci in c_raw]
    grafted = [
        graft_long_legs(c_matched[i], a0, CROTCH_YS[i], leg_y_scale=(0.94 if i == 1 else 1.0))
        for i in range(4)
    ]
    stand_h = float(max(measure_character(grafted[i])["bh"] for i in (0, 2, 3)))
    scale_g = (TARGET_HEIGHT * 0.92) / stand_h
    chew_frames = assemble_aligned_frames([grafted[0], grafted[1], grafted[2], grafted[1]], scale_g)
    burp_frames = assemble_aligned_frames([grafted[1], grafted[3]], scale_g)
    cw, ch, clp, cd = save_animated_webp(chew_frames, [135, 110, 135, 110], 0, OUT_DIR / "chew.webp")
    shutil.copy2(OUT_DIR / "chew.webp", OUT_DIR / "chew_burp.webp")
    bw, bh, blp, bd = save_animated_webp(burp_frames, [150, 900], 1, OUT_DIR / "burp.webp")
    print(f"  chew/chew_burp: {cw}x{ch} loop={clp} durs={cd} ({(OUT_DIR/'chew.webp').stat().st_size:,}B)")
    print(f"  burp:           {bw}x{bh} loop={blp} durs={bd} ({(OUT_DIR/'burp.webp').stat().st_size:,}B)")

    print("3) Color stats:")
    for lbl, im in [
        ("A0_ref", a0),
        ("laugh_intro_0", li_frames[0]),
        ("laugh_outro_0", lo_frames[0]),
        ("chew_C0", chew_frames[0]),
        ("chew_C1", chew_frames[1]),
        ("burp_C3", burp_frames[1]),
    ]:
        log_yellow_stats(lbl, im)

    print("4) Updating manifest.json...")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    st = manifest["states"]
    st["laugh_intro"].update({"width": li_w, "height": li_h, "facing": "left", "animated": True})
    st["laugh_outro"].update({"width": lo_w, "height": lo_h, "facing": "left", "animated": True})
    st["chew"].update({"width": cw, "height": ch, "facing": "front", "animated": True})
    st["chew_burp"].update({"width": cw, "height": ch, "facing": "front", "animated": True})
    st["burp"].update({"width": bw, "height": bh, "facing": "front", "animated": True, "loopOnce": True})
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    verify_path = Path(os.environ.get("TEMP", "/tmp")) / "longleg_verify.png"
    save_verify_strip(
        [
            ("li_0", li_frames[0]),
            ("li_mid", li_frames[len(li_frames) // 2]),
            ("li_end", li_frames[-1]),
            ("lo_0", lo_frames[0]),
            ("lo_mid", lo_frames[len(lo_frames) // 2]),
            ("C0_graft", chew_frames[0]),
            ("C1_graft", chew_frames[1]),
            ("C2_graft", chew_frames[2]),
            ("C3_graft", burp_frames[1]),
        ],
        verify_path,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
