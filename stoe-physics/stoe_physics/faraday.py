"""Faraday waves: a shallow dish of water shaken vertically by the bass.

Linear theory (Benjamin & Ursell 1954). In the frame of a container with
vertical acceleration s(t), gravity becomes g + s(t). Each free-surface mode
η = a_k(t) ψ_k(r, θ) then obeys a damped Mathieu equation

    ä_k + γ_k ȧ_k + [ω_k² + k tanh(k d) · s(t)] a_k = 0,
    ω_k² = (g k + σ k³ / ρ) tanh(k d)                (gravity–capillary dispersion)

with ψ = J_m(k r){cos, sin}(mθ) and J_m'(kR) = 0 (no flow through the wall).
The drive does not push the surface; it modulates its stiffness. A mode grows
only when the drive has energy near 2ω_k (the subharmonic response: the
surface oscillates at half the drive frequency) and the modulation beats
damping. For s = A cos(2ω_k t) the threshold is ε = A k tanh(kd)/ω_k² = 2γ_k/ω_k.

Damping: bulk viscous dissipation γ = 4νk² (Landau & Lifshitz), times
`damping_factor`, plus `extra_gamma` for the wall boundary layer and contact
line, which in real dishes dominate and should be measured.

Not linear: above threshold the linear equation grows without bound. Real
amplitudes are limited by wave nonlinearity (Miles 1984); here a cubic
amplitude-dependent damping  β ω_k (k a_k)² ȧ_k  stands in for it. This term
is phenomenological and only sets the saturated wave height, not where or
whether patterns appear. The linear part is exact. A tiny seeded random
forcing (`noise`, m/s²) stands for the ever-present disturbances that let an
unstable mode start growing; it is deterministic for a given seed.

Units: elevation in metres, drive in m/s².
"""
from __future__ import annotations

import numpy as np
from scipy.special import jnp_zeros, jv

from .bodies import Body, Observable, TWO_PI


class ParametricBank:
    """RK4 integrator for parametrically driven modes; same interface as ModalBank."""

    def __init__(self, omega, gamma, param, k, sr: float, saturation: float, noise: float, seed: int):
        self.omega, self.gamma = np.asarray(omega, float), np.asarray(gamma, float)
        self.param, self.k = np.asarray(param, float), np.asarray(k, float)
        self.sr, self.beta, self.noise = float(sr), float(saturation), float(noise)
        self.rng = np.random.default_rng(seed)
        self.coupling = self.param
        self.latency = 0
        self.reset()

    @property
    def n_modes(self):
        return self.omega.size

    def reset(self):
        self.a = np.zeros(self.n_modes)
        self.v = np.zeros(self.n_modes)
        self._s_prev = 0.0

    def set_state(self, a, v):
        self.a, self.v = np.asarray(a, float).copy(), np.asarray(v, float).copy()

    def _rhs(self, a, v, s, f):
        w2 = self.omega ** 2 + self.param * s
        nl = self.beta * self.omega * (self.k * a) ** 2
        return v, -(self.gamma + nl) * v - w2 * a + f

    def process(self, s):
        s = np.asarray(s, float).ravel()
        h = 1.0 / self.sr
        q = np.empty((self.n_modes, s.size))
        qd = np.empty_like(q)
        a, v, s0 = self.a, self.v, self._s_prev
        kick = self.noise * np.sqrt(h) if self.noise > 0 else 0.0
        for n in range(s.size):
            s1 = s[n]
            sm = 0.5 * (s0 + s1)
            f = kick * self.rng.standard_normal(self.n_modes) / h if kick else 0.0
            k1a, k1v = self._rhs(a, v, s0, f)
            k2a, k2v = self._rhs(a + 0.5 * h * k1a, v + 0.5 * h * k1v, sm, f)
            k3a, k3v = self._rhs(a + 0.5 * h * k2a, v + 0.5 * h * k2v, sm, f)
            k4a, k4v = self._rhs(a + h * k3a, v + h * k3v, s1, f)
            a = a + h / 6.0 * (k1a + 2 * k2a + 2 * k3a + k4a)
            v = v + h / 6.0 * (k1v + 2 * k2v + 2 * k3v + k4v)
            q[:, n], qd[:, n] = a, v
            s0 = s1
        self.a, self.v, self._s_prev = a, v, s0
        return q, qd

    def acceleration(self, q, qd, s):
        s = np.asarray(s, float).ravel()
        w2 = (self.omega ** 2)[:, None] + self.param[:, None] * s[None, :]
        nl = self.beta * self.omega[:, None] * (self.k[:, None] * q) ** 2
        return -(self.gamma[:, None] + nl) * qd - w2 * q

    def energy(self, q, qd):
        return 0.5 * (qd ** 2 + (self.omega ** 2)[:, None] * q ** 2)


class FaradayTank(Body):
    kind = "faraday"
    supports_oversample = False      # low frequencies; RK4 at the audio rate is already very accurate

    def __init__(self, radius: float = 0.04, depth: float = 0.004, *, rho: float = 1000.0,
                 surface_tension: float = 0.072, viscosity: float = 1.0e-6, g: float = 9.81,
                 f_min: float = 3.0, f_max: float = 50.0, m_max: int = 40, n_max: int = 40,
                 damping_factor: float = 1.0, extra_gamma: float = 0.5, saturation: float = 0.5,
                 noise: float = 1e-5):
        self.R, self.d, self.rho, self.sig, self.nu, self.g = map(float, (radius, depth, rho, surface_tension, viscosity, g))
        self.saturation, self.noise = float(saturation), float(noise)
        rows = []
        for m in range(m_max + 1):
            for n, z in enumerate(jnp_zeros(m, n_max), start=1):
                k = z / self.R
                w2 = (self.g * k + self.sig * k ** 3 / self.rho) * np.tanh(k * self.d)
                f = np.sqrt(w2) / TWO_PI
                if f < f_min:
                    continue
                if f > f_max:
                    break
                norm = (self.R ** 2 / 2.0) * (1.0 - (m / z) ** 2) * jv(m, z) ** 2 * (TWO_PI if m == 0 else np.pi)
                for orient in (("c",) if m == 0 else ("c", "s")):
                    rows.append((m, n, orient, k, np.sqrt(w2), 1.0 / np.sqrt(norm)))
        rows.sort(key=lambda r: (r[4], r[2]))
        self._m = np.array([r[0] for r in rows])
        self._sin = np.array([r[2] == "s" for r in rows])
        self._k = np.array([r[3] for r in rows])
        self._amp = np.array([r[5] for r in rows])
        omega = np.array([r[4] for r in rows])
        gamma = damping_factor * 4.0 * self.nu * self._k ** 2 + extra_gamma
        param = self._k * np.tanh(self._k * self.d)
        labels = [{"m": int(r[0]), "n": int(r[1]), "orient": r[2], "k_per_m": float(r[3]),
                   "wavelength_m": float(TWO_PI / r[3]), "f_hz": float(r[4] / TWO_PI),
                   "drive_f_for_onset_hz": float(2 * r[4] / TWO_PI)} for r in rows]
        params = {"radius_m": self.R, "depth_m": self.d, "rho": self.rho, "surface_tension_N_per_m": self.sig,
                  "viscosity_m2_per_s": self.nu, "g": self.g, "f_min": f_min, "f_max": f_max,
                  "damping_factor": damping_factor, "extra_gamma": extra_gamma,
                  "saturation": self.saturation, "noise": self.noise, "model": "Benjamin–Ursell + cubic saturation"}
        super().__init__(omega, gamma, param, labels, params)

    def make_engine(self, keep, sr, seed):
        return ParametricBank(self.omega[keep], self.gamma[keep], self.coupling[keep], self._k[keep],
                              sr, self.saturation, self.noise, seed)

    def threshold_amplitude(self, idx: int) -> float:
        """Drive acceleration amplitude (m/s²) at 2f_k needed to make mode idx grow (linear theory, small ε)."""
        return 2.0 * self.gamma[idx] * self.omega[idx] / self.coupling[idx]

    def shape(self, x, y) -> np.ndarray:
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        r, th = np.hypot(x, y), np.arctan2(y, x)
        mt = self._m[:, None] * th[None, :]
        ang = np.where(self._sin[:, None], np.sin(mt), np.cos(mt))
        out = self._amp[:, None] * jv(self._m[:, None], self._k[:, None] * r[None, :]) * ang
        out[:, r > self.R] = 0.0
        return out

    def grid(self, n: int):
        g = np.linspace(-self.R, self.R, n)
        return np.meshgrid(g, g, indexing="xy")

    def observables(self, grid_n: int = 81, **kw) -> list[Observable]:
        X, Y = self.grid(grid_n)
        B = self.shape(X.ravel(), Y.ravel())
        coords = np.stack([X.ravel(), Y.ravel()], axis=1)
        return [Observable("elevation_ms", coords, B, "q", "m^2", (grid_n, grid_n))]
