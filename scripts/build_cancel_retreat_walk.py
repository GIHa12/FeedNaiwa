#!/usr/bin/env python3
"""
Build a gentle, alternating-leg walk cycle for `assets/naiwahub/cancel_retreat.webp`.

Why:
  The original `dot-naiwa-2022` sprite used for `cancel_retreat.webp` was a
  front-facing crouch/stand pose (`facing: "front"`) that slid sideways without
  alternating legs or turning toward the retreat direction.

Pipeline:
  1. Load the 8 native-alpha, golden-yellow 3D keyframes from `assets/naiwahub/walk_in.webp`
     (read-only; `walk_in.webp` is never modified).
  2. Arrange them into a continuous biomechanical 2-step alternating walk cycle
     [3, 4, 1, 0, 5, 6, 2, 7] (Pass A -> Contact A -> Peak A -> Recovery A ->
     Pass B -> Contact B -> Peak B -> Recovery B).
  3. Stabilize horizontal head/torso drift across frames with exact integer-pixel
     shifts on a 310x384 canvas while keeping every frame's feet grounded at
     y=368 (~95.83% of 384px).
  4. Encode as an infinite-loop (loop=0) animated WebP with uniform 130ms/frame timing:
       - 8 frames @ 130ms = 1040ms full 2-step cycle (~7.69 FPS)
       - 520ms per half-stride / single footstep (slower and more reluctant than
         `walk_in.webp` 115ms and `run_away.webp` 55ms, synced 1:1 to
         `assets/audio/cancel_retreat.wav` soft footfalls).
  5. Update `states.cancel_retreat` metadata in `assets/naiwahub/manifest.json`
     (notably `facing: "right"` so the renderer flips cleanly for left/right retreats).

Usage:
    python scripts/build_cancel_retreat_walk.py
    python scripts/build_cancel_retreat_walk.py --before path/to/old.webp --compare-out path/to/compare.png
"""

from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageSequence

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = PROJECT_ROOT / "assets" / "naiwahub"
WALK_IN_PATH = ASSETS_DIR / "walk_in.webp"
CANCEL_RETREAT_PATH = ASSETS_DIR / "cancel_retreat.webp"
MANIFEST_PATH = ASSETS_DIR / "manifest.json"

WALK_FRAME_ORDER: tuple[int, ...] = (3, 4, 1, 0, 5, 6, 2, 7)
WALK_FRAME_LABELS: tuple[str, ...] = (
    "Pass A (F3)",
    "Contact A (F4)",
    "Peak A (F1)",
    "Recover A (F0)",
    "Pass B (F5)",
    "Contact B (F6)",
    "Peak B (F2)",
    "Recover B (F7)",
)

CANVAS_WIDTH = 310
CANVAS_HEIGHT = 384
FRAME_DURATION_MS = 130  # 8 * 130ms = 1040ms full L+R cycle (520ms/step, ~7.69 FPS)
TARGET_FOOT_Y = 368      # 95.83% of 384px, matching walk_in.webp exact grounding


def read_webp_riff(path: Path) -> tuple[int, list[int]]:
    """Read loop_count (ANIM) and per-frame durations (ANMF) directly from RIFF WebP chunks."""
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


def load_rgba_frames(path: Path) -> list[Image.Image]:
    with Image.open(path) as im:
        return [fr.convert("RGBA") for fr in ImageSequence.Iterator(im)]


def measure_frame_anchors(img: Image.Image) -> dict[str, float | int]:
    """Measure opaque bounds, foot baseline, torso X center, and eye X center."""
    arr = np.array(img)
    alpha = arr[:, :, 3]
    fg = alpha > 20
    ys, xs = np.where(fg)
    if len(xs) == 0:
        raise ValueError("Encountered empty transparent frame")

    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())

    torso_mask = fg.copy()
    torso_mask[:20, :] = False
    torso_mask[230:, :] = False
    _, torso_xs = np.where(torso_mask)
    torso_cx = float(torso_xs.mean()) if len(torso_xs) else 0.5 * (x0 + x1)

    rgb = arr[:, :, :3]
    pupil_mask = fg & (rgb[:, :, 0] < 45) & (rgb[:, :, 1] < 45) & (rgb[:, :, 2] < 45)
    pupil_mask[120:, :] = False
    _, pupil_xs = np.where(pupil_mask)
    eye_cx = float(pupil_xs.mean()) if len(pupil_xs) else torso_cx + 39.0

    body_anchor_x = 0.6 * torso_cx + 0.4 * (eye_cx - 39.0)

    h = arr.shape[0]
    leg_rows = alpha[int(h * 0.82) : int(h * 0.95), :] > 20
    leg_xs = np.where(leg_rows.any(axis=0))[0]
    leg_span = int(leg_xs.max() - leg_xs.min()) if len(leg_xs) else 0

    return {
        "x0": x0,
        "y0": y0,
        "x1": x1,
        "y1": y1,
        "torso_cx": torso_cx,
        "eye_cx": eye_cx,
        "body_anchor_x": body_anchor_x,
        "leg_span": leg_span,
    }


def build_retreat_frames(walk_frames: list[Image.Image]) -> list[Image.Image]:
    if len(walk_frames) < 8:
        raise RuntimeError(f"Expected 8 frames in walk_in.webp, found {len(walk_frames)}")

    ordered = [walk_frames[i] for i in WALK_FRAME_ORDER]
    metrics = [measure_frame_anchors(fr) for fr in ordered]

    target_anchor_x = 172.0
    shifts: list[tuple[int, int]] = []
    min_shifted_x0 = 10**9
    max_shifted_x1 = -10**9
    for m in metrics:
        dx = int(round(target_anchor_x - float(m["body_anchor_x"])))
        dy = int(TARGET_FOOT_Y - int(m["y1"]))
        shifts.append((dx, dy))
        min_shifted_x0 = min(min_shifted_x0, int(m["x0"]) + dx)
        max_shifted_x1 = max(max_shifted_x1, int(m["x1"]) + dx)

    union_w = max_shifted_x1 - min_shifted_x0 + 1
    if union_w > CANVAS_WIDTH - 4:
        raise RuntimeError(f"Stabilized union width {union_w} exceeds canvas width {CANVAS_WIDTH}")
    desired_left = (CANVAS_WIDTH - union_w) // 2
    global_dx = desired_left - min_shifted_x0

    out_frames: list[Image.Image] = []
    for idx, (fr, (dx, dy)) in enumerate(zip(ordered, shifts)):
        fx = dx + global_dx
        canvas = Image.new("RGBA", (CANVAS_WIDTH, CANVAS_HEIGHT), (0, 0, 0, 0))
        canvas.paste(fr, (fx, dy), fr)
        out_m = measure_frame_anchors(canvas)
        print(
            f"  #{idx} ({WALK_FRAME_LABELS[idx]:14s}): shift=({fx:+3d},{dy:+2d}) "
            f"bbox=({out_m['x0']:3d},{out_m['y0']:2d},{out_m['x1']:3d},{out_m['y1']:3d}) "
            f"foot={out_m['y1']} ({out_m['y1']/CANVAS_HEIGHT*100:.2f}%) "
            f"torso_cx={out_m['torso_cx']:.1f} eye_cx={out_m['eye_cx']:.1f} leg_span={out_m['leg_span']}"
        )
        out_frames.append(canvas)

    return out_frames


def render_before_after_sheet(
    before_path: Path, after_frames: list[Image.Image], after_durs: list[int], out_path: Path
) -> None:
    """Save a side-by-side Before vs After contact sheet."""
    before_frames = load_rgba_frames(before_path)
    _, before_durs = read_webp_riff(before_path)
    if len(before_durs) != len(before_frames):
        before_durs = [174] * len(before_frames)

    cols = 8
    thumb_h = 220
    thumb_w = round(CANVAS_WIDTH * (thumb_h / CANVAS_HEIGHT))
    pad = 8
    header_h = 34
    sub_h = 20

    total_w = cols * (thumb_w + pad) + pad
    row_block_h = header_h + sub_h + thumb_h + pad
    total_h = row_block_h * 2 + pad * 2

    canvas = Image.new("RGBA", (total_w, total_h), (20, 24, 34, 255))
    draw = ImageDraw.Draw(canvas)

    def draw_row(
        y_top: int,
        title: str,
        title_color: tuple[int, int, int, int],
        frames: list[Image.Image],
        durs: list[int],
        labels: list[str],
    ) -> None:
        draw.text((pad, y_top + 6), title, fill=title_color)
        y_cards = y_top + header_h
        for i, fr in enumerate(frames[:cols]):
            x0 = pad + i * (thumb_w + pad)
            draw.rectangle([x0, y_cards + sub_h, x0 + thumb_w, y_cards + sub_h + thumb_h], fill=(44, 50, 64, 255))
            gy = y_cards + sub_h + round(thumb_h * 0.96)
            draw.line([(x0, gy), (x0 + thumb_w, gy)], fill=(56, 189, 248, 175), width=1)
            sw, sh = fr.size
            rw = round(sw * (thumb_h / sh))
            ox = x0 + (thumb_w - rw) // 2
            scaled = fr.resize((rw, thumb_h), Image.Resampling.LANCZOS)
            canvas.alpha_composite(scaled, (ox, y_cards + sub_h))

            m = measure_frame_anchors(fr)
            info = f"{labels[i]} | {durs[i]}ms | span={m['leg_span']}"
            draw.text((x0 + 3, y_cards + 3), info, fill=(226, 232, 240, 255))

    draw_row(
        pad,
        "BEFORE cancel_retreat.webp (dot-naiwa-2022) - front crouch/stand sliding sideways, no leg stride",
        (252, 165, 165, 255),
        before_frames,
        before_durs,
        [f"F{i}" for i in range(len(before_frames))],
    )
    draw_row(
        pad + row_block_h + pad,
        "AFTER cancel_retreat.webp - 8f @ 130ms=1040ms (7.69fps, 520ms/step) | Facing right, alternating legs, grounded 95.8%",
        (134, 239, 172, 255),
        after_frames,
        after_durs,
        [f"#{i}" for i in range(len(after_frames))],
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.convert("RGB").save(out_path, format="PNG")
    print(f"Saved before/after contact sheet: {out_path}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build alternating-leg cancel_retreat.webp from walk_in.webp")
    parser.add_argument("--walk-in", type=Path, default=WALK_IN_PATH)
    parser.add_argument("--out", type=Path, default=CANCEL_RETREAT_PATH)
    parser.add_argument("--manifest", type=Path, default=MANIFEST_PATH)
    parser.add_argument("--before", type=Path, default=None, help="Optional old cancel_retreat.webp for comparison sheet")
    parser.add_argument("--compare-out", type=Path, default=None, help="Optional PNG path for before-vs-after sheet")
    args = parser.parse_args()

    if not args.walk_in.is_file():
        raise FileNotFoundError(f"Missing source sprite: {args.walk_in}")

    print(f"Loading keyframes from {args.walk_in} (read-only)...")
    walk_frames = load_rgba_frames(args.walk_in)

    print("Assembling stabilized 2-step alternating cancel-retreat walk frames:")
    retreat_frames = build_retreat_frames(walk_frames)
    durations = [FRAME_DURATION_MS] * len(retreat_frames)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    retreat_frames[0].save(
        args.out,
        format="WEBP",
        save_all=True,
        append_images=retreat_frames[1:],
        duration=durations,
        loop=0,
        lossless=False,
        quality=95,
        alpha_quality=100,
        method=6,
        exact=True,
    )

    loop_read, durs_read = read_webp_riff(args.out)
    total_ms = sum(durs_read)
    fps = len(durs_read) * 1000.0 / total_ms if total_ms else 0.0
    print(
        f"Wrote {args.out}: {CANVAS_WIDTH}x{CANVAS_HEIGHT} frames={len(durs_read)} "
        f"loop={loop_read} durs={durs_read} total={total_ms}ms (~{fps:.2f} FPS) "
        f"size={args.out.stat().st_size:,}B"
    )

    if args.manifest and args.manifest.is_file():
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        retreat_state = manifest.setdefault("states", {}).setdefault("cancel_retreat", {})
        retreat_state.update(
            {
                "file": args.out.name,
                "animated": True,
                "facing": "right",
                "width": CANVAS_WIDTH,
                "height": CANVAS_HEIGHT,
                "sourceTitle": "奶蛙失落慢步交替迈腿退场",
                "sourceUrl": "https://naiwahub.com/zh/memes/dot-naiwa-2025",
            }
        )
        args.manifest.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"Updated {args.manifest} -> states.cancel_retreat")

    if args.before and args.compare_out and args.before.is_file():
        render_before_after_sheet(args.before, retreat_frames, durs_read, args.compare_out)

    return 0


if __name__ == "__main__":
    sys.exit(main())
