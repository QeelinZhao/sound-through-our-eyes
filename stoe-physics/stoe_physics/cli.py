"""Command line: python -m stoe_physics.cli BODY.json INPUT.wav OUT_DIR [--run RUN.json]"""
from __future__ import annotations

import argparse
import json

import numpy as np
from scipy.io import wavfile

from .bodies import body_from_config
from .simulate import RunConfig, simulate, write_datapack


def read_wav_mono(path: str):
    sr, x = wavfile.read(path)
    if np.issubdtype(x.dtype, np.integer):
        x = x.astype(np.float64) / np.iinfo(x.dtype).max
    x = np.asarray(x, float)
    if x.ndim == 2:
        x = x.mean(axis=1)
    return int(sr), x


def main(argv=None):
    p = argparse.ArgumentParser(description="Drive a resonating body with a recording and write a data package.")
    p.add_argument("body", help="body config JSON")
    p.add_argument("input", help="mono or stereo WAV (stereo is averaged)")
    p.add_argument("out", help="output directory")
    p.add_argument("--run", help="run config JSON (frame_rate, drive_gain, laser, sand, …)")
    a = p.parse_args(argv)
    with open(a.body) as f:
        body = body_from_config(json.load(f))
    cfg = RunConfig(**json.load(open(a.run))) if a.run else RunConfig()
    sr, x = read_wav_mono(a.input)
    res = simulate(body, x, sr, cfg)
    out = write_datapack(a.out, body, x, sr, cfg, res, source_name=a.input)
    print(f"wrote {out} ({res.mode_energy.shape[0]} frames, {len(res.kept_modes)} active modes)")


if __name__ == "__main__":
    main()
