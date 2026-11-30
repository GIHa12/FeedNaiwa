#!/usr/bin/env python3
"""
Synthesize a dedicated, gentle cancel-retreat audio clip (`assets/audio/cancel_retreat.wav`).

Why:
  When the user cancels feeding, reusing the upbeat entrance `walk_steps.wav`
  (with its entrance melody and heavy stomping) feels jarring and mismatched.
  This generates a soft, cute descending two-note "aww~" droop cue followed by
  light, muffled receding foot-pads synced to `cancel_retreat.webp`'s 520ms
  Contact frames (#1/#5 at 0.13s, 0.65s, 1.17s, 1.69s).

Output:
  Stereo 44.1kHz 16-bit PCM WAV (`1.85s`, peak normalized to `0.48`).
"""

from __future__ import annotations

import argparse
import sys
import wave
from pathlib import Path

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = PROJECT_ROOT / "assets" / "audio" / "cancel_retreat.wav"

SAMPLE_RATE = 44100
DURATION_S = 1.85
TARGET_PEAK = 0.48


def synth_gliss_note(
    n_samples: int,
    sr: int,
    start_s: float,
    dur_s: float,
    freq_fn,
    amp: float,
    attack_s: float = 0.012,
    decay_rate: float = 7.0,
) -> np.ndarray:
    """Render a warm marimba/woodwind-like gliding tone into a zero-padded mono buffer."""
    buf = np.zeros(n_samples, dtype=np.float64)
    i0 = max(0, int(round(start_s * sr)))
    i1 = min(n_samples, int(round((start_s + dur_s) * sr)))
    if i1 <= i0:
        return buf

    t = np.arange(i1 - i0, dtype=np.float64) / sr
    u = np.clip(t / dur_s, 0.0, 1.0)
    freqs = freq_fn(u)
    phase = 2.0 * np.pi * np.cumsum(freqs) / sr

    # Warm rounded tone (fundamental + gentle 2nd/3rd harmonics)
    wave_sig = (
        np.sin(phase)
        + 0.18 * np.sin(2.0 * phase)
        + 0.05 * np.sin(3.0 * phase)
    )

    # Smooth attack, exponential decay, and clean tail taper
    att = np.clip(t / max(1e-4, attack_s), 0.0, 1.0)
    att = att * att * (3.0 - 2.0 * att)
    tail_fade = np.clip((dur_s - t) / 0.035, 0.0, 1.0)
    env = att * np.exp(-decay_rate * t) * tail_fade

    buf[i0:i1] = amp * env * wave_sig
    return buf


def synth_soft_footpad(
    n_samples: int,
    sr: int,
    start_s: float,
    amp: float,
    rng: np.random.Generator,
) -> np.ndarray:
    """Render a light, muffled cushioned foot-pad (~42ms) with zero harsh stomp."""
    buf = np.zeros(n_samples, dtype=np.float64)
    dur_s = 0.044
    i0 = max(0, int(round(start_s * sr)))
    i1 = min(n_samples, int(round((start_s + dur_s) * sr)))
    if i1 <= i0:
        return buf

    t = np.arange(i1 - i0, dtype=np.float64) / sr
    u = t / dur_s
    # Soft pitch drop 145Hz -> 65Hz
    freqs = 145.0 * np.power(65.0 / 145.0, u)
    phase = 2.0 * np.pi * np.cumsum(freqs) / sr
    thump = np.sin(phase)

    # Tiny smoothed-noise cloth/pad brush
    noise = rng.normal(0.0, 1.0, size=len(t))
    kernel = np.ones(19, dtype=np.float64) / 19.0
    brush = np.convolve(noise, kernel, mode="same")

    att = np.clip(t / 0.004, 0.0, 1.0)
    env = att * np.exp(-68.0 * t) * np.clip((dur_s - t) / 0.008, 0.0, 1.0)
    buf[i0:i1] = amp * env * (0.85 * thump + 0.15 * brush)
    return buf


def build_cancel_retreat_audio(out_path: Path) -> None:
    n_samples = int(round(DURATION_S * SAMPLE_RATE))
    rng = np.random.default_rng(20261130)

    mono = np.zeros(n_samples, dtype=np.float64)

    # Layer A (0.00s..0.48s): Gentle descending two-note "aww~" cartoon droop cue
    mono += synth_gliss_note(
        n_samples,
        SAMPLE_RATE,
        start_s=0.01,
        dur_s=0.19,
        freq_fn=lambda u: 659.25 + (587.33 - 659.25) * (u ** 1.2),  # E5 -> D5
        amp=0.55,
        attack_s=0.012,
        decay_rate=7.5,
    )
    mono += synth_gliss_note(
        n_samples,
        SAMPLE_RATE,
        start_s=0.18,
        dur_s=0.30,
        freq_fn=lambda u: np.where(
            u < 0.5,
            554.37 + (440.0 - 554.37) * (u / 0.5),
            440.0 + (392.0 - 440.0) * ((u - 0.5) / 0.5),
        ),  # C#5 -> A4 -> G4 gentle sigh
        amp=0.52,
        attack_s=0.014,
        decay_rate=6.2,
    )

    # Layer B: Soft muffled receding foot-pads locked to 520ms contact cadence
    step_times = (0.13, 0.65, 1.17, 1.69)
    step_amps = (0.28, 0.22, 0.15, 0.09)
    for t_step, a_step in zip(step_times, step_amps):
        mono += synth_soft_footpad(n_samples, SAMPLE_RATE, t_step, a_step, rng)

    # Master 15ms fade-in and 120ms fade-out
    fade_in = int(round(0.015 * SAMPLE_RATE))
    fade_out = int(round(0.120 * SAMPLE_RATE))
    mono[:fade_in] *= np.linspace(0.0, 1.0, fade_in)
    mono[-fade_out:] *= np.linspace(1.0, 0.0, fade_out)

    if not np.all(np.isfinite(mono)):
        raise RuntimeError("Generated audio contains non-finite values")

    peak = float(np.max(np.abs(mono)))
    if peak <= 1e-9:
        raise RuntimeError("Generated audio is silent")
    mono = mono * (TARGET_PEAK / peak)

    # Subtle stereo width (gentle centered mix)
    pcm_mono = np.clip(np.round(mono * 32767.0), -32767, 32767).astype(np.int16)
    stereo = np.column_stack([pcm_mono, pcm_mono]).ravel()

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(stereo.tobytes())

    final_peak = float(np.max(np.abs(pcm_mono))) / 32767.0
    print(
        f"Wrote {out_path}: channels=2 sr={SAMPLE_RATE} dur={n_samples / SAMPLE_RATE:.2f}s "
        f"peak={final_peak:.3f} size={out_path.stat().st_size:,}B"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Build gentle cancel_retreat.wav audio")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    build_cancel_retreat_audio(args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
