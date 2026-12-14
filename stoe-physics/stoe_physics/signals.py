"""Test signals: band-limited and click-free, so drive spectra are known exactly."""
from __future__ import annotations

import numpy as np


def _fade(n: int, sr: float, fade_s: float) -> np.ndarray:
    env = np.ones(n)
    k = min(int(fade_s * sr), n // 2)
    if k > 0:
        ramp = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, k))
        env[:k], env[-k:] = ramp, ramp[::-1]
    return env


def tones(freqs, amps=None, duration: float = 1.0, sr: int = 48000, fade_s: float = 0.02) -> np.ndarray:
    freqs = np.atleast_1d(np.asarray(freqs, float))
    amps = np.ones_like(freqs) if amps is None else np.asarray(amps, float)
    t = np.arange(int(duration * sr)) / sr
    x = (amps[:, None] * np.sin(2 * np.pi * freqs[:, None] * t[None, :])).sum(axis=0)
    return x * _fade(t.size, sr, fade_s)


def harmonic_tone(f0: float, duration: float = 1.0, sr: int = 48000, rolloff: float = 1.0,
                  odd_only: bool = False, fade_s: float = 0.02) -> np.ndarray:
    """Additive tone with partial amplitudes 1/n^rolloff, all below Nyquist."""
    n = np.arange(1, int((sr / 2) // f0) + 1)
    if odd_only:
        n = n[n % 2 == 1]
    return tones(n * f0, 1.0 / n ** rolloff, duration, sr, fade_s)


def midi_to_hz(m) -> np.ndarray:
    return 440.0 * 2.0 ** ((np.asarray(m, float) - 69.0) / 12.0)
