"""Timpani: a circular membrane loaded by the surrounding air and by the kettle.

An ideal membrane has inharmonic modes (1,1):(2,1):(3,1):(4,1) = 1 : 1.34 : 1.66 : 1.98.
On a real kettledrum they sit near 1 : 1.5 : 2 : 2.5 (a harmonic series on a missing
fundamental), which is why timpani have a definite pitch. The cause is the air.

Model, per angular order m (modes with different m do not couple):

1. In-vacuo membrane modes φ_mn = A·J_m(α_mn r/R)·{cos, sin}(mθ), mass-normalised.
2. Air above and below the head (Rayleigh, baffled). In the wavenumber domain the
   pressure on the surface is p̂ = ρω² ŵ / √(k² − k₀²), k₀ = ω/c. With
   F_i(k) = ∫₀^R f_i(r) J_m(kr) r dr (closed form by Lommel's integral), the modal
   air loading is
       added mass   M_ij(ω) = ρ c_m ∫_{k₀}^∞ F_i F_j  k / √(k² − k₀²) dk
       radiation    R_ij(ω) = ρ ω c_m ∫_0^{k₀} F_i F_j  k / √(k₀² − k²) dk
   with c_m = 2π for m = 0 and π otherwise. Evanescent (k > k₀) air on both faces adds
   mass; only the outer face radiates (the kettle is closed).
3. Kettle: the enclosed air of volume V is compressed by any net volume displacement,
   adding stiffness ρc² V_i V_j / V with V_i = ∫ φ_i dA. Only m = 0 modes are affected.
4. Each mode's frequency depends on itself through k₀ = ω/c, so the generalised
   eigenproblem (Ω² + K_kettle) v = ω² (I + M(ω)) v is solved by fixed-point iteration
   on each mode. Damping = radiation (vᵀRv / vᵀMv) + an internal loss 1/Q_int.

Validated pieces (tests/test_drums.py): the Hankel transform against quadrature; the
added mass of a baffled rigid piston, (8/3)ρa³; its low-frequency radiation
resistance, ρcπa²(ka)²/2; the in-vacuo limit; and the resulting overtone ratios
against measured kettledrums (Fletcher & Rossing, The Physics of Musical Instruments).

Simplifications, stated: the head is treated as baffled; inside the kettle the air
is a lumped spring plus evanescent mass, without the kettle's own acoustic modes.
"""
from __future__ import annotations

import numpy as np
from scipy.linalg import eigh
from scipy.special import jn_zeros, jv, jvp

from .bodies import Body, Observable, TWO_PI


def hankel_mode(m: int, alpha: float, R: float, k: np.ndarray) -> np.ndarray:
    """F(k) = ∫₀^R J_m(αr/R) J_m(kr) r dr, closed form (Lommel), for J_m(α) = 0."""
    k = np.asarray(k, float)
    a = alpha / R
    out = np.empty_like(k)
    near = np.abs(k - a) < 1e-7 * a
    kk = k[~near]
    out[~near] = R * a * jv(m, kk * R) * jvp(m, alpha) / (kk ** 2 - a ** 2)
    out[near] = 0.5 * R ** 2 * jvp(m, alpha) ** 2
    return out


_GL = {}
def _gl(n):
    if n not in _GL:
        _GL[n] = np.polynomial.legendre.leggauss(n)
    return _GL[n]


def air_loading(F: np.ndarray, kgrid_fn, k0: float, c_m: float, rho: float, omega: float, kmax: float, n: int = 600):
    """Added-mass and radiation-resistance matrices for profiles F(k) given as a callable (n_modes, k)."""
    # k > k0: k = k0 cosh u  →  integrand F_i F_j k0 cosh u du ; k0 = 0 handled as plain k-integral of F_i F_j
    if k0 > 0:
        umax = np.arccosh(max(kmax / k0, 1.0 + 1e-9))
        u, w = _gl(n)
        u = 0.5 * (u + 1) * umax; w = 0.5 * w * umax
        k = k0 * np.cosh(u)
        Fk = F(k)
        M = rho * c_m * (Fk * (w * k0 * np.cosh(u))) @ Fk.T
        v, wv = _gl(200)
        v = 0.5 * (v + 1) * (np.pi / 2); wv = 0.5 * wv * (np.pi / 2)
        k2 = k0 * np.sin(v)
        Fk2 = F(k2)
        Rm = rho * omega * c_m * (Fk2 * (wv * k0 * np.sin(v))) @ Fk2.T
    else:
        # split the range so the slowly decaying tail is integrated accurately
        edges = np.concatenate([[0.0], np.geomspace(1e-3 * kmax, kmax, 60)])
        M = 0.0
        for a, b in zip(edges[:-1], edges[1:]):
            x, w = _gl(24)
            k = 0.5 * (b - a) * (x + 1) + a; w = 0.5 * (b - a) * w
            Fk = F(k); M = M + rho * c_m * (Fk * w) @ Fk.T
        Rm = np.zeros_like(M)
    return M, Rm


class Timpani(Body):
    kind = "timpani"

    def __init__(self, radius: float = 0.328, sigma: float = 0.262, tension: float | None = None, *,
                 f11: float | None = 146.8, kettle_volume: float = 0.14, rho_air: float = 1.204, c_air: float = 343.0,
                 air_sides: int = 2, m_max: int = 6, n_max: int = 4, Q_int: float = 300.0,
                 strike: dict | None = None, iterations: int = 8):
        self.R, self.sigma, self.V, self.rho_a, self.c_a = float(radius), float(sigma), float(kettle_volume), float(rho_air), float(c_air)
        a11 = jn_zeros(1, 1)[0]
        if tension is None:
            # first pass at the in-vacuo frequency; the air then pulls (1,1) down, so iterate the tension
            tension = self.sigma * (TWO_PI * f11 * self.R / a11) ** 2
        self.strike = strike or {"r": 0.75, "theta": 0.0}      # timpanists play about a quarter of the way in from the rim
        self.air_sides, self.Q_int = int(air_sides), float(Q_int)
        for _ in range(4 if f11 is not None else 1):
            self._solve(tension, m_max, n_max, iterations)
            if f11 is None:
                break
            got = next(l["f_hz"] for l in self.labels if (l["m"], l["n"]) == (1, 1))
            tension *= (f11 / got) ** 2
            if abs(got / f11 - 1) < 1e-5:
                break
        self.T = tension
        self.params.update({"tension_N_per_m": float(tension), "f11_target_hz": f11})

    def _solve(self, tension, m_max, n_max, iterations):
        R, sig = self.R, self.sigma
        c = np.sqrt(tension / sig)
        rows = []                       # (m, n_index, orient, omega, gamma, coeffs over in-vacuo n, alphas, amps)
        kmax = 400.0 / R
        for m in range(m_max + 1):
            alphas = jn_zeros(m, n_max)
            amps = 1.0 / np.sqrt(sig * R ** 2 / 2 * jv(m + 1, alphas) ** 2 * (TWO_PI if m == 0 else np.pi))
            Om2 = np.diag((alphas * c / R) ** 2)
            c_m = TWO_PI if m == 0 else np.pi
            F = lambda k, m=m, alphas=alphas, amps=amps: np.stack([amps[i] * hankel_mode(m, alphas[i], R, k) for i in range(len(alphas))])
            Kk = np.zeros_like(Om2)
            if m == 0 and self.V > 0:
                Vi = amps * TWO_PI * R ** 2 * jv(1, alphas) / alphas            # ∫ φ dA
                Kk = self.rho_a * self.c_a ** 2 * np.outer(Vi, Vi) / self.V
            for j in range(n_max):
                w = alphas[j] * c / R
                for _ in range(iterations):
                    M_a, R_a = air_loading(F, None, w / self.c_a, c_m, self.rho_a, w, kmax)
                    Mtot = np.eye(n_max) + self.air_sides * M_a
                    lam, V = eigh(Om2 + Kk, Mtot)
                    w_new = np.sqrt(lam[j])
                    if abs(w_new - w) < 1e-9 * w:
                        w = w_new; break
                    w = w_new
                v = V[:, j]                                       # vᵀ Mtot v = 1
                gamma = float(v @ R_a @ v) + w / self.Q_int       # radiation through the outer face only
                for orient in (("c",) if m == 0 else ("c", "s")):
                    rows.append((m, j + 1, orient, w, gamma, v.copy(), alphas, amps))
        rows.sort(key=lambda r: (r[3], r[2]))
        self._rows = rows
        omega = np.array([r[3] for r in rows]); gamma = np.array([r[4] for r in rows])
        f11 = next(r[3] for r in rows if (r[0], r[1]) == (1, 1)) / TWO_PI
        vac = {(m, n): jn_zeros(m, n)[-1] * c / R / TWO_PI for m in range(m_max + 1) for n in range(1, n_max + 1)}
        labels = [{"m": r[0], "n": r[1], "orient": r[2], "f_hz": float(r[3] / TWO_PI), "ratio_to_f11": float(r[3] / TWO_PI / f11),
                   "f_vacuum_hz": float(vac[(r[0], r[1])]), "Q": float(r[3] / r[4]), "radiation_gamma": float(r[4] - r[3] / self.Q_int)} for r in rows]
        params = {"radius_m": R, "sigma_kg_per_m2": sig, "kettle_volume_m3": self.V, "rho_air": self.rho_a, "c_air": self.c_a,
                  "air_sides": self.air_sides, "Q_int": self.Q_int, "m_max": m_max, "n_max": n_max, "strike": self.strike,
                  "model": "Rayleigh air loading (baffled) + lumped kettle stiffness"}
        Body.__init__(self, omega, gamma, np.zeros_like(omega), labels, params)
        r0, t0 = self.strike["r"] * R, self.strike["theta"]
        self.coupling = self.shape([r0 * np.cos(t0)], [r0 * np.sin(t0)])[:, 0]      # point force (N)

    def shape(self, x, y) -> np.ndarray:
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        r, th = np.hypot(x, y), np.arctan2(y, x)
        out = np.zeros((len(self._rows), x.size))
        for k, (m, n, orient, w, g, v, alphas, amps) in enumerate(self._rows):
            radial = sum(v[i] * amps[i] * jv(m, alphas[i] * r / self.R) for i in range(len(v)))
            out[k] = radial * (np.sin(m * th) if orient == "s" else np.cos(m * th))
        out[:, r > self.R] = 0.0
        return out

    def sand_domain(self) -> dict:
        return {"type": "disk", "R": self.R}

    def grid(self, n):
        g = np.linspace(-self.R, self.R, n)
        return np.meshgrid(g, g, indexing="xy")

    def observables(self, grid_n: int = 81, **kw) -> list[Observable]:
        X, Y = self.grid(grid_n)
        B = self.shape(X.ravel(), Y.ravel())
        coords = np.stack([X.ravel(), Y.ravel()], axis=1)
        return [Observable("displacement_ms", coords, B, "q", "m^2", (grid_n, grid_n)),
                Observable("velocity_ms", coords, B, "qdot", "m^2/s^2", (grid_n, grid_n)),
                Observable("acceleration_ms", coords, B, "qddot", "m^2/s^4", (grid_n, grid_n))]
