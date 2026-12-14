"""Timpani air loading and the nonlinear cymbal plate."""
import numpy as np
import pytest
from scipy.special import j1, jv, jn_zeros

from stoe_physics.cymbal import VonKarmanBank, VonKarmanDisk, _Basis
from stoe_physics.timpani import Timpani, air_loading, hankel_mode

RHO = 1.204


# ------------------------------------------------------------------ timpani
def test_hankel_transform_matches_quadrature():
    R, m, alpha = 0.3, 2, jn_zeros(2, 3)[-1]
    k = np.array([1.0, 7.3, alpha / R, 25.0, 80.0])
    x, w = np.polynomial.legendre.leggauss(400)
    r = (x + 1) * R / 2; w = w * R / 2
    num = np.array([np.sum(w * jv(m, alpha * r / R) * jv(m, kk * r) * r) for kk in k])
    np.testing.assert_allclose(hankel_mode(m, alpha, R, k), num, rtol=1e-9, atol=1e-12)


def test_baffled_piston_added_mass_is_eight_thirds_rho_a_cubed():
    a = 0.2
    F = lambda k: (a * j1(k * a) / np.where(k == 0, 1e-30, k))[None, :]
    M, _ = air_loading(F, None, 0.0, 2 * np.pi, RHO, 0.0, kmax=4000 / a)
    assert M[0, 0] == pytest.approx(8 / 3 * RHO * a ** 3, rel=2e-3)


def test_piston_radiation_resistance_low_frequency():
    a, c = 0.1, 343.0
    w = 2 * np.pi * 50.0; k0 = w / c                 # ka ≈ 0.09
    F = lambda k: (a * j1(k * a) / np.where(k == 0, 1e-30, k))[None, :]
    _, Rm = air_loading(F, None, k0, 2 * np.pi, RHO, w, kmax=2000 / a)
    assert Rm[0, 0] == pytest.approx(RHO * c * np.pi * a ** 2 * (k0 * a) ** 2 / 2, rel=5e-3)


def test_timpani_without_air_is_an_ideal_membrane():
    tp = Timpani(f11=None, tension=3000.0, rho_air=1e-9, kettle_volume=0.0, m_max=3, n_max=2)
    f = {(l["m"], l["n"]): l["f_hz"] for l in tp.labels}
    a = {mn: jn_zeros(mn[0], mn[1])[-1] for mn in f}
    for mn in f:
        assert f[mn] / f[(1, 1)] == pytest.approx(a[mn] / a[(1, 1)], rel=1e-6)


def test_timpani_overtones_match_measured_kettledrum():
    tp = Timpani()            # 65 cm head, mylar, 0.14 m³ kettle, tuned to D3
    r = {(l["m"], l["n"]): l["ratio_to_f11"] for l in tp.labels}
    measured = {(2, 1): 1.50, (3, 1): 1.97, (4, 1): 2.44}   # Fletcher & Rossing, kettledrum with air loading
    for mn, v in measured.items():
        assert r[mn] == pytest.approx(v, rel=0.04)
    ideal = {(2, 1): 1.34, (3, 1): 1.66, (4, 1): 1.98}
    for mn in ideal:                                          # the air moves them away from the ideal membrane
        assert abs(r[mn] - measured[mn]) < abs(ideal[mn] - measured[mn]) / 3
    q = {(l["m"], l["n"]): l["Q"] for l in tp.labels}
    assert q[(0, 1)] < q[(1, 1)] / 4          # the (0,1) mode radiates like a piston and dies quickly


# ------------------------------------------------------------------ cymbal / von Kármán plate
LEISSA_CLAMPED_DISK = [10.2158, 21.260, 21.260, 34.877, 34.877, 39.771]


def test_clamped_disk_linear_frequencies():
    p = VonKarmanDisk(support="edge_clamped", nu=0.3, degree=12, inplane_degree=8, n_modes=8)
    np.testing.assert_allclose([l["lambda"] for l in p.labels[:6]], LEISSA_CLAMPED_DISK, rtol=5e-4)


def test_force_is_gradient_of_stretching_energy():
    p = VonKarmanDisk(n_modes=12)
    q = np.random.default_rng(1).standard_normal(p.n_modes) * 2e-4
    e = 1e-9 * np.ones(1)
    g = np.array([(p.membrane(q + e * np.eye(p.n_modes)[k])[3] - p.membrane(q - e * np.eye(p.n_modes)[k])[3]) / 2e-9 for k in range(p.n_modes)])
    f = p.force(q)
    assert np.abs(f - g).max() < 1e-7 * np.abs(f).max()
    np.testing.assert_allclose(p.force(2 * q), 8 * f, rtol=1e-9)      # cubic


def test_classical_one_term_large_deflection():
    """Restricted to the shape (1 − r²/a²)², the model reproduces the energy-method relation
    w₀/h + c (w₀/h)³ = p a⁴/(64 D h): c = 0.471 with the in-plane field minimised exactly,
    versus 0.488 in Timoshenko & Woinowsky-Krieger, whose in-plane field is a two-term guess."""
    p = VonKarmanDisk(support="edge_clamped", nu=0.3, degree=12, inplane_degree=14, n_modes=3)
    b = _Basis(0, p.R, 2); e = b.eval(p.qx, p.qy); c0 = b.eval(np.array([0.0]), np.array([0.0]))[0][0, 0]
    p.phx, p.phy = e[1] / c0, e[2] / c0
    Bxx, Byy, Bxy = e[3] / c0, e[4] / c0, e[5] / c0
    kb = p.D * np.sum(p.qw * (Bxx ** 2 + Byy ** 2 + 2 * p.nu * Bxx * Byy + 2 * (1 - p.nu) * Bxy ** 2))
    assert np.sum(p.qw * e[0] / c0) / kb == pytest.approx(p.R ** 4 / (64 * p.D), rel=1e-9)   # linear: exact
    w0 = 1e-4
    c = 4 * p.membrane(np.array([w0]))[3] / w0 ** 4 * p.h ** 2 / kb
    assert c == pytest.approx(0.488, rel=0.05)


def test_energy_is_conserved_without_damping_or_drive():
    p = VonKarmanDisk(n_modes=10, Q=1e12)
    bank = VonKarmanBank(p, np.arange(p.n_modes), 48000, max_wh=0.03)
    bank.q = np.zeros(p.n_modes); bank.q[[0, 2, 5]] = [3e-3, 2e-3, 1e-3]      # several thicknesses: strongly nonlinear
    bank.prev_state = (bank.q.copy(), bank.v.copy())
    E0 = p.energy_total(bank.q, bank.v)
    bank.process(np.zeros(9600))
    assert abs(p.energy_total(bank.q, bank.v) / E0 - 1) < 1e-5


def _free_frequency(p, k, amp):
    bank = VonKarmanBank(p, np.arange(p.n_modes), 48000, max_wh=0.1)
    bank.q = np.zeros(p.n_modes); bank.q[k] = amp; bank.prev_state = (bank.q.copy(), bank.v.copy())
    q, _ = bank.process(np.zeros(int(48000 * 2.0)))
    x = q[k]; zc = np.flatnonzero((x[:-1] > 0) & (x[1:] <= 0))
    return (len(zc) - 1) / ((zc[-1] - zc[0]) / 48000)


def test_hardening_backbone():
    """A large-amplitude plate vibrates faster; the shift grows with amplitude squared."""
    p = VonKarmanDisk(support="edge_clamped", n_modes=6, Q=1e12)
    f0 = p.freqs[0]
    s1 = _free_frequency(p, 0, 0.12 * p.h) / f0 - 1
    s2 = _free_frequency(p, 0, 0.24 * p.h) / f0 - 1
    assert s1 > 0 and s2 / s1 == pytest.approx(4.0, rel=0.1)


def test_struck_hard_the_plate_sounds_frequencies_it_was_not_driven_at():
    """A linear plate driven at one frequency vibrates only at that frequency. The nonlinear plate,
    driven hard, creates new ones (harmonics and combinations): the start of the energy cascade."""
    p = VonKarmanDisk(n_modes=16, Q=300)
    sr = 48000; t = np.arange(int(sr * 1.5)) / sr
    fd = p.freqs[5]
    out = []
    for gain in (0.02, 4.0):
        bank = VonKarmanBank(p, np.arange(p.n_modes), sr)
        q, _ = bank.process(gain * np.sin(2 * np.pi * fd * t))
        w = p.coupling @ q[:, -sr // 2:]                       # displacement at the strike point, last 0.5 s
        spec = np.abs(np.fft.rfft(w * np.hanning(w.size))) ** 2
        f = np.fft.rfftfreq(w.size, 1 / sr)
        out.append(spec[np.abs(f - fd) > 6].sum() / spec.sum())
    assert out[0] < 1e-3 and out[1] > 50 * out[0]


# ------------------------------------------------------------------ curved cymbal (shallow shell)
def test_zero_dome_is_the_flat_plate():
    a = VonKarmanDisk(n_modes=8)
    b = VonKarmanDisk(n_modes=8, dome_height=0.0, bell_height=0.0)
    np.testing.assert_allclose(a.freqs, b.freqs, rtol=1e-12)
    assert np.abs(b.KcM).max() == 0.0


def _axisymmetric(p):
    r = np.linspace(0.2, 0.9, 6) * p.R
    out = []
    for k in range(p.n_modes):
        v = [p.shape(r * np.cos(a), r * np.sin(a))[k] for a in (0.0, 0.37, 1.21, 2.5)]
        if max(np.abs(x - v[0]).max() for x in v) < 1e-3 * np.abs(v[0]).max():
            out.append(k)
    return out


def test_curvature_stiffness_approaches_reissner_for_higher_modes():
    """Shallow spherical cap: ω² − ω²_plate → E/(ρ R_c²) (Reissner) once boundary effects fade.
    The clamped fundamental is stiffened more, because its shape is not a Laplacian eigenfunction."""
    R, H = 0.2, 0.001
    kw = dict(radius=R, support="edge_clamped", nu=0.3, n_modes=60, degree=22, inplane_degree=18)
    flat, shell = VonKarmanDisk(**kw), VonKarmanDisk(**kw, dome_height=H)
    fa, sa = _axisymmetric(flat), _axisymmetric(shell)
    add = shell.E / (shell.rho * (R ** 2 / (2 * H)) ** 2)
    ratios = [(shell.omega[sa[j]] ** 2 - flat.omega[fa[j]] ** 2) / add for j in range(3)]
    assert ratios[0] > 1.5 and ratios[0] > ratios[1] > ratios[2]
    assert 0.9 < ratios[2] < 1.25


def test_curved_force_is_gradient_and_has_a_quadratic_part():
    c = VonKarmanDisk.crash(n_modes=12)
    q = np.random.default_rng(3).standard_normal(c.n_modes) * 2e-4
    U = lambda x: c.membrane(x)[3] - 0.5 * x @ c.KcM @ x
    g = np.array([(U(q + 1e-9 * e) - U(q - 1e-9 * e)) / 2e-9 for e in np.eye(c.n_modes)])
    f = c.force(q)
    assert np.abs(f - g).max() < 1e-5 * np.abs(f).max()
    assert np.abs(f + c.force(-q)).max() > 0.1 * np.abs(f).max()          # even (quadratic) part: curvature
    flat = VonKarmanDisk(n_modes=12)
    assert np.abs(flat.force(q) + flat.force(-q)).max() < 1e-12 * np.abs(flat.force(q)).max()


def test_curved_energy_is_conserved():
    c = VonKarmanDisk.crash(n_modes=10, Q=1e12)
    bank = VonKarmanBank(c, np.arange(c.n_modes), 48000, max_wh=0.05)
    bank.q = np.zeros(c.n_modes); bank.q[[0, 3, 6]] = [1e-3, 5e-4, 2.5e-4]; bank.prev_state = (bank.q.copy(), bank.v.copy())
    E0 = c.energy_total(bank.q, bank.v)
    bank.process(np.zeros(9600))
    assert abs(c.energy_total(bank.q, bank.v) / E0 - 1) < 1e-5
