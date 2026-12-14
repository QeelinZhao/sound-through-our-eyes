"""Plate, bar and Faraday tank against published and analytic results."""
import numpy as np
import pytest
from scipy.special import jvp

from stoe_physics import CircularMembrane, RunConfig, simulate
from stoe_physics.bar import FreeBar
from stoe_physics.faraday import FaradayTank, ParametricBank
from stoe_physics.particles import bilinear
from stoe_physics.plate import KirchhoffPlate
from stoe_physics.signals import tones

SR = 48000

# Leissa, Vibration of Plates (NASA SP-160, 1969): free square plate, ν = 0.3, λ = ω a² √(ρh/D)
LEISSA_FREE_SQUARE = [13.468, 19.596, 24.270, 34.801, 34.801, 61.093]


def test_free_square_plate_matches_leissa():
    p = KirchhoffPlate(0.3, 0.3, 0.002, nu=0.3, support="free", degree=18, n_modes=8)
    lam = [l["lambda"] for l in p.labels[:6]]
    np.testing.assert_allclose(lam, LEISSA_FREE_SQUARE, rtol=2e-4)


def test_plate_modes_mass_orthonormal_and_clamped_at_centre():
    p = KirchhoffPlate(0.24, 0.20, 0.001, degree=14, n_modes=12)
    xg, wg = np.polynomial.legendre.leggauss(40)
    X, Y = np.meshgrid(xg * p.a / 2, xg * p.b / 2, indexing="ij")
    W = np.outer(wg, wg).ravel() * p.a * p.b / 4
    phi = p.shape(X.ravel(), Y.ravel())
    gram = p.rho_h * (phi * W) @ phi.T
    np.testing.assert_allclose(gram, np.eye(p.n_modes), atol=1e-9)
    scale = np.abs(phi).max()
    assert np.abs(p.shape([0.0], [0.0])).max() < 1e-10 * scale
    assert np.abs(p.grad([0.0], [0.0])).max() < 1e-8 * scale / p.a
    # base drive: κ = −∫ρh φ dA
    np.testing.assert_allclose(p.coupling, -p.rho_h * (phi * W).sum(axis=1), rtol=1e-9, atol=1e-12)


def test_plate_gradient_matches_finite_difference():
    p = KirchhoffPlate(0.24, 0.20, 0.001, degree=12, n_modes=10)
    rng = np.random.default_rng(1)
    x, y = (rng.random(30) - 0.5) * 0.9 * p.a, (rng.random(30) - 0.5) * 0.9 * p.b
    h = 1e-7
    g = p.grad(x, y)
    fx = (p.shape(x + h, y) - p.shape(x - h, y)) / (2 * h)
    fy = (p.shape(x, y + h) - p.shape(x, y - h)) / (2 * h)
    s = np.abs(g).max()
    assert np.abs(g[:, 0] - fx).max() / s < 1e-6 and np.abs(g[:, 1] - fy).max() / s < 1e-6


def test_uniform_free_bar_matches_euler_bernoulli():
    b = FreeBar(0.4, 0.05, 0.02, n_modes=4)
    I, A = 0.05 * 0.02 ** 3 / 12, 0.05 * 0.02
    beta_L = np.array([4.730040745, 7.853204624, 10.995607838])
    f = beta_L ** 2 / (2 * np.pi * 0.4 ** 2) * np.sqrt(b.E * I / (b.rho * A))
    np.testing.assert_allclose(b.freqs[:3], f, rtol=1e-6)
    np.testing.assert_allclose(b.freqs[:3] / b.freqs[0], [1, 2.7565, 5.4039], atol=1e-4)


def test_bar_tuning():
    m = FreeBar.tuned(261.63)                      # marimba C4
    assert m.freqs[0] == pytest.approx(261.63, rel=1e-6)
    np.testing.assert_allclose(m.freqs[1:3] / m.freqs[0], [4.0, 10.0], rtol=1.5e-2)
    x = FreeBar.tuned(523.25, ratios=(3.0, 6.0))   # xylophone C5
    np.testing.assert_allclose(x.freqs[1:3] / x.freqs[0], [3.0, 6.0], rtol=2e-3)


def test_faraday_dispersion_and_wall_condition():
    t = FaradayTank(radius=0.04, f_max=30)
    for i in range(0, t.n_modes, 37):
        k, lab = t._k[i], t.labels[i]
        w2 = (t.g * k + t.sig * k ** 3 / t.rho) * np.tanh(k * t.d)
        assert lab["f_hz"] == pytest.approx(np.sqrt(w2) / (2 * np.pi), rel=1e-12)
        assert abs(jvp(lab["m"], k * t.R)) < 1e-10   # no flow through the wall


def _growth(eps_over_threshold):
    w0, gamma, c = 2 * np.pi * 20.0, 1.5, 100.0
    A = eps_over_threshold * 2 * gamma * w0 / c      # threshold: ε = A c / ω0² = 2γ/ω0
    sr = 4000
    bank = ParametricBank([w0], [gamma], [c], [1.0], sr, saturation=0.0, noise=0.0, seed=0)
    bank.set_state([1e-6], [0.0])
    t = np.arange(int(sr * 6)) / sr
    q, qd = bank.process(A * np.cos(2 * w0 * t))
    env = np.sqrt(q[0] ** 2 + (qd[0] / w0) ** 2)
    sl = slice(sr, None)
    rate = np.polyfit(t[sl], np.log(env[sl]), 1)[0]
    theory = A * c / w0 / 4 - gamma / 2              # small-ε Mathieu growth rate
    return rate, theory


def test_faraday_onset_threshold():
    below, _ = _growth(0.8)
    above, theory = _growth(1.6)
    assert below < 0 < above
    assert above == pytest.approx(theory, rel=0.1)


def test_faraday_response_is_subharmonic():
    w0, gamma, c, sr = 2 * np.pi * 20.0, 1.5, 100.0, 4000
    bank = ParametricBank([w0], [gamma], [c], [1.0], sr, saturation=0.5, noise=0.0, seed=0)
    bank.set_state([1e-6], [0.0])
    t = np.arange(sr * 8) / sr
    q, _ = bank.process(3 * 2 * gamma * w0 / c * np.cos(2 * w0 * t))
    tail = q[0, -sr * 2:]
    spec = np.abs(np.fft.rfft(tail * np.hanning(tail.size)))
    f = np.fft.rfftfreq(tail.size, 1 / sr)
    assert f[np.argmax(spec)] == pytest.approx(20.0, abs=0.6)   # half the 40 Hz drive
    assert np.isfinite(tail).all() and np.abs(tail).max() < 1.0  # saturation keeps it bounded


def test_sand_on_shaken_plate_finds_nodal_lines():
    p = KirchhoffPlate(0.24, 0.24, 0.0008, degree=14, n_modes=20, Q=150)
    i = int(np.argmax(np.abs(p.coupling[3:]))) + 3
    s = tones([p.freqs[i]], duration=2.0, sr=SR, fade_s=0.05)
    # free edges move a lot, so as on a real Chladni plate many grains bounce off the edge
    cfg = RunConfig(grid_n=81, drive_gain=30.0, seed=2, sand={"n": 3000, "record": 10})
    res = simulate(p, s, SR, cfg)
    v = res.fields["velocity_ms"][-20].reshape(81, 81)
    pos = res.sand["final_all"]
    pos = pos[~np.isnan(pos[:, 0])]
    assert pos.shape[0] > 300
    vg = np.sqrt(bilinear(v, p.a / 2, pos[:, 0], pos[:, 1], p.b / 2)).mean()
    rng = np.random.default_rng(0)
    u = (rng.random((3000, 2)) - 0.5) * p.a
    vu = np.sqrt(bilinear(v, p.a / 2, u[:, 0], u[:, 1], p.b / 2)).mean()
    assert vg < 0.3 * vu


def test_mode_pruning_changes_fields_negligibly():
    mem = CircularMembrane.tuned(100.0, 0.15, 0.26, m_max=5, n_max=4)
    s = tones([100.0, 230.0, 415.0], duration=0.4, sr=SR)
    a = simulate(mem, s, SR, RunConfig(grid_n=31, prune_tol=0.0, observables=["velocity_ms"]))
    b = simulate(mem, s, SR, RunConfig(grid_n=31, observables=["velocity_ms"]))
    fa, fb = a.fields["velocity_ms"], b.fields["velocity_ms"]
    assert np.abs(fa - fb).max() < 1e-5 * fa.max()
