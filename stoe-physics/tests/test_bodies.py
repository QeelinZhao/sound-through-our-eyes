"""Mode shapes and eigenfrequencies against textbook values."""
import numpy as np
import pytest

from stoe_physics.bodies import ALPHA01, AirColumn, CircularMembrane, StringHarp

# Zeros of J_m (Abramowitz & Stegun, Table 9.5)
BESSEL_ZEROS = {(0, 1): 2.404825557695773, (0, 2): 5.520078110286311, (1, 1): 3.831705970207512,
                (2, 1): 5.135622301840683, (1, 2): 7.015586669815619, (3, 1): 6.380161895923984}


def membrane(**kw):
    return CircularMembrane.tuned(100.0, 0.15, 0.26, m_max=4, n_max=3, **kw)


def test_bessel_zeros_and_frequency_ratios():
    mem = membrane()
    for lab in mem.labels:
        key = (lab["m"], lab["n"])
        if key in BESSEL_ZEROS:
            assert lab["alpha"] == pytest.approx(BESSEL_ZEROS[key], rel=1e-12)
            assert lab["f_hz"] == pytest.approx(100.0 * BESSEL_ZEROS[key] / ALPHA01, rel=1e-12)
    ratios = sorted({round(l["ratio_to_f01"], 3) for l in mem.labels})[:4]
    assert ratios == [1.0, 1.593, 2.136, 2.295]


def test_membrane_modes_are_mass_orthonormal():
    mem = membrane()
    n = 401
    g = np.linspace(-mem.R, mem.R, n)
    X, Y = np.meshgrid(g, g)
    phi = mem.shape(X.ravel(), Y.ravel())
    dA = (g[1] - g[0]) ** 2
    gram = mem.sigma * phi @ phi.T * dA
    np.testing.assert_allclose(gram, np.eye(mem.n_modes), atol=1.5e-2)


def test_membrane_gradient_matches_finite_difference():
    mem = membrane()
    rng = np.random.default_rng(0)
    r = 0.9 * mem.R * np.sqrt(rng.random(50))
    t = 2 * np.pi * rng.random(50)
    x, y = r * np.cos(t), r * np.sin(t)
    h = 1e-7
    g = mem.grad(x, y)
    fx = (mem.shape(x + h, y) - mem.shape(x - h, y)) / (2 * h)
    fy = (mem.shape(x, y + h) - mem.shape(x, y - h)) / (2 * h)
    scale = np.abs(g).max()
    assert np.abs(g[:, 0] - fx).max() / scale < 1e-6
    assert np.abs(g[:, 1] - fy).max() / scale < 1e-6


def test_uniform_pressure_excites_only_axisymmetric_modes():
    mem = membrane(drive={"type": "uniform"})
    m = np.array([l["m"] for l in mem.labels])
    k = np.abs(mem.coupling)
    assert k[m > 0].max() < 1e-10 * k[m == 0].max()
    # analytic ∫φ dA for m = 0:  A · 2π R² J1(α)/α
    from scipy.special import jv
    for i in np.flatnonzero(m == 0):
        a = mem.labels[i]["alpha"]
        amp = 1 / np.sqrt(mem.sigma * mem.R ** 2 / 2 * jv(1, a) ** 2 * 2 * np.pi)
        assert mem.coupling[i] == pytest.approx(amp * 2 * np.pi * mem.R ** 2 * jv(1, a) / a, rel=1e-9)


def test_offset_drive_breaks_symmetry():
    mem = membrane()   # default: Gaussian pressure patch off centre on the +x axis
    m = np.array([l["m"] for l in mem.labels])
    sin = np.array([l["orient"] == "s" for l in mem.labels])
    assert np.abs(mem.coupling[(m > 0) & ~sin]).max() > 0.05 * np.abs(mem.coupling).max()
    assert np.abs(mem.coupling[sin]).max() < 1e-10 * np.abs(mem.coupling).max()   # mirror symmetry about x


def test_string_harmonics_and_inharmonicity():
    h = StringHarp([110.0], n_harmonics=8)
    np.testing.assert_allclose(h.freqs, 110.0 * np.arange(1, 9), rtol=1e-12)
    B = 4e-4
    hp = StringHarp([110.0], n_harmonics=8, B=B)
    n = np.arange(1, 9)
    np.testing.assert_allclose(hp.freqs, n * 110.0 * np.sqrt(1 + B * n ** 2), rtol=1e-12)
    # mass normalisation ∫ μ φ² dx = 1
    x = np.linspace(0, h.L, 20001)
    phi = h._amp * np.sin(3 * np.pi * x / h.L)
    assert np.trapezoid(h.mu * phi ** 2, x) == pytest.approx(1.0, rel=1e-6)


def test_air_column_harmonic_series():
    oo = AirColumn(0.6, ends="open-open", n_modes=6)
    co = AirColumn(0.6, ends="closed-open", n_modes=6)
    np.testing.assert_allclose(oo.freqs / oo.freqs[0], np.arange(1, 7), rtol=1e-12)
    np.testing.assert_allclose(co.freqs / co.freqs[0], [1, 3, 5, 7, 9, 11], rtol=1e-12)
    assert oo.freqs[0] == pytest.approx(343 / (2 * (0.6 + 2 * 0.6133 * 0.0095)), rel=1e-12)
    # boundary conditions: pressure node at the virtual open ends, antinode at a closed end
    assert np.abs(oo.psi([-oo.delta])).max() < 1e-12
    assert np.abs(co.dpsi([0.0])).max() < 1e-12
