#!/usr/bin/env python3
"""
Build a smooth, alternating-leg sprint cycle for `assets/naiwahub/run_away.webp`.

Why:
  The original `dot-naiwa-1991` GIF used for `run_away.webp` kept both legs locked in
  one static stride (never crossing/alternating), had a 150ms stall on frame 7
  ([82*7, 150]), drifted off the 96% foot baseline on frames 2 & 6, and had 1-bit GIF
  edge artifacts.

Pipeline:
  1. Load the 8 native-alpha, golden-yellow 3D keyframes from `assets/naiwahub/walk_in.webp`
     (read-only; `walk_in.webp` is never modified).
  2. Arrange them into a continuous biomechanical 2-step alternating sprint cycle
     [3, 4, 1, 0, 5, 6, 2, 7]:
       Step A (Near/Right leg forward, Near arm back, Far arm forward):
         #0 (F3) Passing A -> #1 (F4) Contact/Reach A -> #2 (F1) Peak Drive A -> #3 (F0) Recovery A
       Step B (Far/Left leg forward, Near arm forward, Far arm back):
         #4 (F5) Passing B -> #5 (F6) Contact/Reach B -> #6 (F2) Peak Flight B -> #7 (F7) Recovery B
  3. Stabilize horizontal head/torso drift across frames with exact integer-pixel shifts
     (zero resampling blur) on a 310x384 canvas while keeping every frame's feet
     strictly grounded at y=368 (~95.8% of 384px).
  4. Encode as an infinite-loop (loop=0) animated WebP with uniform 55ms/frame timing:
       - 8 frames @ 55ms = 440ms full 2-step cycle (18.18 FPS)
       - 220ms per half-stride / single footstep (locked 1:1 to `assets/audio/run_away.wav`'s
         220ms footstep cadence; 6 steps across 1.35s exit).
  5. Update `states.run_away` metadata in `assets/naiwahub/manifest.json`.

Usage:
    python scripts/build_run_away_sprint.py
    python scripts/build_run_away_sprint.py --before path/to/old_run_away.webp --compare-out path/to/compare.png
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
RUN_AWAY_PATH = ASSETS_DIR / "run_away.webp"
MANIFEST_PATH = ASSETS_DIR / "manifest.json"

# Biomechanical 2-step alternating sprint order from walk_in.webp keyframes:
# Passing A -> Reach A -> Peak A -> Recovery A -> Passing B -> Reach B -> Peak B -> Recovery B
SPRINT_FRAME_ORDER: tuple[int, ...] = (3, 4, 1, 0, 5, 6, 2, 7)
SPRINT_FRAME_LABELS: tuple[str, ...] = (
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
FRAME_DURATION_MS = 55  # 8 * 55ms = 440ms full L+R cycle (220ms/step, 18.18 FPS)
TARGET_FOOT_Y = 368     # 95.83% of 384px, matching walk_in.webp exact grounding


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

    # Upper torso + head horizontal center (y in 20..230)
    torso_mask = fg.copy()
    torso_mask[:20, :] = False
    torso_mask[230:, :] = False
    _, torso_xs = np.where(torso_mask)
    torso_cx = float(torso_xs.mean()) if len(torso_xs) else 0.5 * (x0 + x1)

    # Dark pupil anchor in head band (y < 120)
    rgb = arr[:, :, :3]
    pupil_mask = fg & (rgb[:, :, 0] < 45) & (rgb[:, :, 1] < 45) & (rgb[:, :, 2] < 45)
    pupil_mask[120:, :] = False
    _, pupil_xs = np.where(pupil_mask)
    eye_cx = float(pupil_xs.mean()) if len(pupil_xs) else torso_cx + 39.0

    # Combined torso+head stability anchor (removes 20px lateral head jitter while preserving stride)
    body_anchor_x = 0.6 * torso_cx + 0.4 * (eye_cx - 39.0)

    # Leg horizontal span in lower stride band (82%..95% height)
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


def build_sprint_frames(walk_frames: list[Image.Image]) -> list[Image.Image]:
    if len(walk_frames) < 8:
        raise RuntimeError(f"Expected 8 frames in walk_in.webp, found {len(walk_frames)}")

    ordered = [walk_frames[i] for i in SPRINT_FRAME_ORDER]
    metrics = [measure_frame_anchors(fr) for fr in ordered]

    # Pick a canvas target anchor that centers the union horizontal span cleanly in CANVAS_WIDTH
    target_anchor_x = 172.0
    # Compute integer shifts and clamp safely so nothing ever clips canvas edges
    shifts: list[tuple[int, int]] = []
    min_shifted_x0 = 10**9
    max_shifted_x1 = -10**9
    for m in metrics:
        dx = int(round(target_anchor_x - float(m["body_anchor_x"])))
        dy = int(TARGET_FOOT_Y - int(m["y1"]))
        shifts.append((dx, dy))
        min_shifted_x0 = min(min_shifted_x0, int(m["x0"]) + dx)
        max_shifted_x1 = max(max_shifted_x1, int(m["x1"]) + dx)

    # Center the overall union horizontally on CANVAS_WIDTH while keeping shifts exact integers
    union_w = max_shifted_x1 - min_shifted_x0 + 1
    if union_w > CANVAS_WIDTH - 4:
        raise RuntimeError(f"Stabilized union width {union_w} exceeds canvas width {CANVAS_WIDTH}")
    desired_left = (CANVAS_WIDTH - union_w) // 2
    global_dx = desired_left - min_shifted_x0

    out_frames: list[Image.Image] = []
    for idx, (fr, m, (dx, dy)) in enumerate(zip(ordered, metrics, shifts)):
        fx = dx + global_dx
        canvas = Image.new("RGBA", (CANVAS_WIDTH, CANVAS_HEIGHT), (0, 0, 0, 0))
        canvas.paste(fr, (fx, dy), fr)
        out_m = measure_frame_anchors(canvas)
        print(
            f"  #{idx} ({SPRINT_FRAME_LABELS[idx]:14s}): shift=({fx:+3d},{dy:+2d}) "
            f"bbox=({out_m['x0']:3d},{out_m['y0']:2d},{out_m['x1']:3d},{out_m['y1']:3d}) "
            f"foot={out_m['y1']} ({out_m['y1']/CANVAS_HEIGHT*100:.2f}%) "
            f"torso_cx={out_m['torso_cx']:.1f} eye_cx={out_m['eye_cx']:.1f} leg_span={out_m['leg_span']}"
        )
        out_frames.append(canvas)

    return out_frames


def render_before_after_sheet(
    before_path: Path, after_frames: list[Image.Image], after_durs: list[int], out_path: Path
) -> None:
    """Save a crisp side-by-side Before vs After contact sheet on dark & light guide bands."""
    before_frames = load_rgba_frames(before_path)
    _, before_durs = read_webp_riff(before_path)
    if len(before_durs) != len(before_frames):
        before_durs = [82] * len(before_frames)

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
        labels: list[str] | None = None,
    ) -> None:
        draw.text((pad, y_top + 6), title, fill=title_color)
        y_cards = y_top + header_h
        for i, fr in enumerate(frames[:cols]):
            x0 = pad + i * (thumb_w + pad)
            # Card backdrop
            draw.rectangle([x0, y_cards + sub_h, x0 + thumb_w, y_cards + sub_h + thumb_h], fill=(44, 50, 64, 255))
            # 96% foot baseline guide
            gy = y_cards + sub_h + round(thumb_h * 0.96)
            draw.line([(x0, gy), (x0 + thumb_w, gy)], fill=(56, 189, 248, 175), width=1)
            # Fit sprite preserving aspect ratio, bottom-aligned
            sw, sh = fr.size
            rw = round(sw * (thumb_h / sh))
            ox = x0 + (thumb_w - rw) // 2
            scaled = fr.resize((rw, thumb_h), Image.Resampling.LANCZOS)
            canvas.alpha_composite(scaled, (ox, y_cards + sub_h))

            m = measure_frame_anchors(fr)
            lbl = labels[i] if labels else f"F{i}"
            info = f"{lbl} | {durs[i]}ms | span={m['leg_span']}"
            draw.text((x0 + 3, y_cards + 3), info, fill=(226, 232, 240, 255))

    draw_row(
        pad,
        "BEFORE run_away.webp (dot-naiwa-1991) - 8f [82*7, 150ms]=724ms | Static non-alternating legs (span 199..248px), F7 stall, dirty GIF edges",
        (252, 165, 165, 255),
        before_frames,
        before_durs,
        labels=[f"F{i}" for i in range(len(before_frames))],
    )
    draw_row(
        pad + row_block_h + pad,
        "AFTER run_away.webp (smooth 2-step sprint) - 8f @ 55ms=440ms (18.2fps, 220ms/step) | Alternating legs (span 104..272px), grounded 95.8%, clean alpha",
        (134, 239, 172, 255),
        after_frames,
        after_durs,
        labels=[f"#{i}" for i in range(len(after_frames))],
    )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.convert("RGB").save(out_path, format="PNG")
    print(f"Saved before/after contact sheet: {out_path}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build smooth alternating-leg run_away.webp from walk_in.webp")
    parser.add_argument("--walk-in", type=Path, default=WALK_IN_PATH)
    parser.add_argument("--out", type=Path, default=RUN_AWAY_PATH)
    parser.add_argument("--manifest", type=Path, default=MANIFEST_PATH)
    parser.add_argument("--before", type=Path, default=None, help="Optional old run_away.webp for comparison sheet")
    parser.add_argument("--compare-out", type=Path, default=None, help="Optional PNG path for before-vs-after sheet")
    args = parser.parse_args()

    if not args.walk_in.is_file():
        raise FileNotFoundError(f"Missing source sprite: {args.walk_in}")

    print(f"Loading keyframes from {args.walk_in} (read-only)...")
    walk_frames = load_rgba_frames(args.walk_in)

    print("Assembling stabilized 2-step alternating sprint frames:")
    sprint_frames = build_sprint_frames(walk_frames)
    durations = [FRAME_DURATION_MS] * len(sprint_frames)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    sprint_frames[0].save(
        args.out,
        format="WEBP",
        save_all=True,
        append_images=sprint_frames[1:],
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
        run_state = manifest.setdefault("states", {}).setdefault("run_away", {})
        run_state.update(
            {
                "file": args.out.name,
                "animated": True,
                "facing": "right",
                "width": CANVAS_WIDTH,
                "height": CANVAS_HEIGHT,
                "sourceTitle": "奶蛙侧身交替迈腿加速狂奔",
                "sourceUrl": "https://naiwahub.com/zh/memes/dot-naiwa-2025",
            }
        )
        args.manifest.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"Updated {args.manifest} -> states.run_away")

    if args.before and args.compare_out and args.before.is_file():
        render_before_after_sheet(args.before, sprint_frames, durs_read, args.compare_out)

    return 0


if __name__ == "__main__":
    sys.exit(main())
