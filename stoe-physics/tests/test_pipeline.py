"""Optics, sand, the run pipeline and the data package."""
import json

import h5py
import numpy as np
import pytest

from stoe_physics import CircularMembrane, RunConfig, StringHarp, simulate, write_datapack
from stoe_physics.optics import laser_spot
from stoe_physics.signals import tones

SR = 48000


def test_laser_exact_reduces_to_small_angle_lever():
    g = np.array([[1e-4, -2e-4]])
    assert np.allclose(laser_spot(g, 1.0), -2.0 * g, rtol=1e-7)
    big = np.array([[0.2, 0.0]])
    # exact: −2L g / (1 − |g|²)
    assert laser_spot(big, 1.0)[0, 0] == pytest.approx(-2 * 0.2 / (1 - 0.04), rel=1e-12)


def test_frame_fields_match_direct_computation():
    mem = CircularMembrane.tuned(120.0, 0.15, 0.26, m_max=3, n_max=2)
    s = tones([120.0, 310.0], duration=0.25, sr=SR)
    cfg = RunConfig(frame_rate=60, grid_n=21, observables=["displacement_ms"], drive_gain=5.0)
    res = simulate(mem, s, SR, cfg)
    # recompute frame 10 the slow way: u(x,t) on the grid, then mean of u²
    from stoe_physics.modal import ModalBank, prepare_drive
    keep = res.kept_modes
    bank = ModalBank(mem.omega[keep], mem.gamma[keep], mem.coupling[keep], SR * 4)
    q, _ = bank.process(prepare_drive(np.pad(s * 5.0, (0, (-s.size) % (SR // 60))), 4))
    q = q[:, ::4]
    hop = SR // 60
    B = res.observables["displacement_ms"].basis[keep]
    u = B.T @ q[:, 10 * hop:11 * hop]
    np.testing.assert_allclose(res.fields["displacement_ms"][10], (u ** 2).mean(axis=1), rtol=1e-9, atol=1e-30)


def test_sand_collects_on_nodal_lines():
    mem = CircularMembrane.tuned(100.0, 0.15, 0.26, m_max=3, n_max=2, Q=60)
    target = next(i for i, l in enumerate(mem.labels) if (l["m"], l["n"], l["orient"]) == (2, 1, "c"))
    f = mem.freqs[target]
    s = tones([f], duration=2.0, sr=SR, fade_s=0.05)
    cfg = RunConfig(frame_rate=60, grid_n=81, drive_gain=120.0, seed=3,
                    observables=["velocity_ms", "acceleration_ms"], sand={"n": 3000, "record": 10})
    res = simulate(mem, s, SR, cfg)
    # The off-centre drive also moves other modes slightly (off resonance), so the true
    # nodal set is that of the simulated field, not of the (2,1) mode alone.
    from stoe_physics.particles import bilinear
    v_ms = res.fields["velocity_ms"][-20].reshape(cfg.grid_n, cfg.grid_n)
    pos = res.sand["final_all"]
    v_grain = np.sqrt(bilinear(v_ms, mem.R, pos[:, 0], pos[:, 1]))
    rng = np.random.default_rng(0)
    r = mem.R * np.sqrt(rng.random(3000)); t = 2 * np.pi * rng.random(3000)
    v_uniform = np.sqrt(bilinear(v_ms, mem.R, r * np.cos(t), r * np.sin(t)))
    assert v_grain.mean() < 0.2 * v_uniform.mean()
    # The clamped rim is itself a nodal line, so many grains end there. Away from the rim the
    # pattern is the (2,1) one: grains sit near the diagonals (cos 2θ = 0), not on the axes.
    inner = np.hypot(pos[:, 0], pos[:, 1]) < 0.85 * mem.R
    ang = np.mod(np.arctan2(pos[inner, 1], pos[inner, 0]), np.pi / 2)
    assert np.mean(np.abs(ang - np.pi / 4) < np.pi / 12) > 0.6


def test_datapack_roundtrip_and_determinism(tmp_path):
    mem = CircularMembrane.tuned(90.0, 0.15, 0.26, m_max=3, n_max=2)
    s = tones([90.0, 135.0], duration=0.3, sr=SR)
    cfg = RunConfig(grid_n=25, drive_gain=30.0, seed=7,
                    laser={"mirror": [0.05, 0.02], "screen_distance": 1.5}, sand={"n": 500, "record": 100})
    r1 = simulate(mem, s, SR, cfg)
    r2 = simulate(mem, s, SR, cfg)
    np.testing.assert_array_equal(r1.sand["positions"], r2.sand["positions"])
    np.testing.assert_array_equal(r1.laser["spot"], r2.laser["spot"])
    out = write_datapack(tmp_path / "run", mem, s, SR, cfg, r1, source_name="test")
    meta = json.loads((out / "meta.json").read_text())
    assert meta["schema"] == "stoe-run/1" and meta["config"]["seed"] == 7
    with h5py.File(out / "run.h5") as h:
        assert h["laser/spot"].shape == (s.size, 2)
        assert h["frames/mode_energy"].shape == (r1.mode_energy.shape[0], mem.n_modes)
        np.testing.assert_allclose(h["fields/velocity_ms"][:], r1.fields["velocity_ms"], rtol=1e-6)


def test_sympathetic_resonance_lights_the_right_strings():
    harp = StringHarp.chromatic(48, 72, n_harmonics=10, Q=300)   # C3..C5
    c4 = 440 * 2 ** ((60 - 69) / 12)
    s = tones([c4 * n for n in range(1, 6)], [1 / n for n in range(1, 6)], duration=1.0, sr=SR)
    res = simulate(harp, s, SR, RunConfig(observables=["displacement_ms"]))
    per_string = harp.string_energy(res.mode_energy[-10:].mean(axis=0))
    midi = np.arange(48, 73)
    top = set(midi[np.argsort(per_string)[::-1][:4]])
    # C4 itself, plus strings whose partials coincide with C4's: C3 (2nd partial = C4), C5, G4 (~3rd partial)
    assert 60 in top and 48 in top and 72 in top
