"""Resonating bodies, one per Hornbostel–Sachs family.

Concept
-------
Each instrument's own signal drives a resonator of the same family, the way
a piano string rings when someone sings into the piano with the damper
pedal held, or the way the "seeing sound" membrane is driven by a speaker.
What the visualiser shows is therefore a physically real response:
*how a matched resonator would move under this sound*.

Every body is described by modes: eigenfrequency ω_k, damping γ_k, mode
shape φ_k(x), and the participation factor κ_k of its configured drive.
Mode shapes of mechanical bodies are mass-normalised (∫ρ φ_j φ_k = δ_jk) so
modal energies come out in joules when the inputs are SI.

Implemented here:
- CircularMembrane  (membranophones: drums, the seeing-sound membrane)
- StringHarp        (chordophones: a bank of strings tuned to pitches)
- AirColumn         (aerophones: open-open or closed-open tube)
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.special import jn_zeros, jv, jvp

TWO_PI = 2.0 * np.pi
ALPHA01 = float(jn_zeros(0, 1)[0])


@dataclass
class Observable:
    """A field u(x, t) = Σ_k basis[k, p] · state_k(t) sampled at points p."""
    name: str
    coords: np.ndarray   # (P, d)
    basis: np.ndarray    # (K, P)
    state: str           # 'q', 'qdot' or 'qddot'
    unit: str
    grid_shape: tuple | None = None
    drive_term: str | None = None   # 'vel' / 'accel': add the moving support's own motion (base excitation)


def _damping(omega: np.ndarray, Q: float | None, gamma: float | None) -> np.ndarray:
    if gamma is not None:
        return np.full_like(omega, float(gamma))
    if Q is None or Q <= 0:
        raise ValueError("give either a damping rate gamma or a quality factor Q > 0")
    return omega / float(Q)


class Body:
    kind = "body"

    def __init__(self, omega, gamma, coupling, labels, params):
        self.omega = np.asarray(omega, float)
        self.gamma = np.asarray(gamma, float)
        self.coupling = np.asarray(coupling, float)
        self.labels = labels
        self.params = params

    @property
    def n_modes(self) -> int:
        return self.omega.size

    @property
    def freqs(self) -> np.ndarray:
        return self.omega / TWO_PI

    def observables(self, **kw) -> list[Observable]:
        raise NotImplementedError

    def meta(self) -> dict:
        return {"kind": self.kind, "params": self.params, "n_modes": int(self.n_modes)}


# --------------------------------------------------------------------------
# Membranophone
# --------------------------------------------------------------------------
class CircularMembrane(Body):
    """Ideal circular membrane clamped at r = R.

    u(r, θ, t) = Σ q_k(t) φ_k(r, θ),
    φ = A · J_m(α_mn r / R) · {cos mθ, sin mθ},   ω_mn = α_mn √(T/σ) / R,
    A chosen so that ∫ σ φ² dA = 1.

    Drive types (s(t) is in pascal for pressure drives, newton for 'point'):
      {"type": "uniform"}                       uniform pressure: only m = 0 modes respond
      {"type": "gaussian", "x": .., "y": .., "width": ..}  pressure patch (coordinates in metres)
      {"type": "point", "x": .., "y": ..}       point force
    """
    kind = "membrane"

    def __init__(self, radius: float, tension: float, sigma: float, *, m_max: int = 8,
                 n_max: int = 6, Q: float | None = 30.0, gamma: float | None = None,
                 drive: dict | None = None, f_max: float | None = None):
        self.R, self.T, self.sigma = float(radius), float(tension), float(sigma)
        self.c = np.sqrt(self.T / self.sigma)
        modes = []
        for m in range(m_max + 1):
            for n, alpha in enumerate(jn_zeros(m, n_max), start=1):
                w = alpha * self.c / self.R
                if f_max is not None and w / TWO_PI > f_max:
                    continue
                norm = self.sigma * (self.R ** 2 / 2.0) * jv(m + 1, alpha) ** 2 * (TWO_PI if m == 0 else np.pi)
                for orient in (("c",) if m == 0 else ("c", "s")):
                    modes.append({"m": m, "n": n, "orient": orient, "alpha": float(alpha),
                                  "omega": float(w), "amp": float(1.0 / np.sqrt(norm))})
        modes.sort(key=lambda d: (d["omega"], d["orient"]))
        self._m = np.array([d["m"] for d in modes])
        self._alpha = np.array([d["alpha"] for d in modes])
        self._amp = np.array([d["amp"] for d in modes])
        self._sin = np.array([d["orient"] == "s" for d in modes])
        omega = np.array([d["omega"] for d in modes])
        self.drive = drive or {"type": "gaussian", "x": 0.35 * self.R, "y": 0.0, "width": 0.15 * self.R}
        labels = [{"m": d["m"], "n": d["n"], "orient": d["orient"], "alpha": d["alpha"],
                   "f_hz": d["omega"] / TWO_PI, "ratio_to_f01": d["alpha"] / ALPHA01} for d in modes]
        params = {"radius_m": self.R, "tension_N_per_m": self.T, "sigma_kg_per_m2": self.sigma,
                  "wave_speed_m_per_s": float(self.c), "m_max": m_max, "n_max": n_max,
                  "Q": Q, "gamma": gamma, "drive": self.drive, "f_max": f_max,
                  "f01_hz": float(ALPHA01 * self.c / self.R / TWO_PI)}
        super().__init__(omega, _damping(omega, Q, gamma), np.zeros_like(omega), labels, params)
        self.coupling = self._coupling(self.drive)

    @classmethod
    def tuned(cls, f01: float, radius: float, sigma: float, **kw) -> "CircularMembrane":
        """Membrane whose fundamental (0,1) mode sits at f01 Hz."""
        tension = sigma * (TWO_PI * f01 * radius / ALPHA01) ** 2
        return cls(radius, tension, sigma, **kw)

    # ---- mode shapes -----------------------------------------------------
    def _angular(self, theta):
        mt = self._m[:, None] * theta[None, :]
        return np.where(self._sin[:, None], np.sin(mt), np.cos(mt))

    def _angular_deriv(self, theta):
        m = self._m[:, None]
        mt = m * theta[None, :]
        return np.where(self._sin[:, None], m * np.cos(mt), -m * np.sin(mt))

    def shape(self, x, y) -> np.ndarray:
        """φ_k at points (x, y) in metres. Returns (K, P); zero outside the rim."""
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        r, th = np.hypot(x, y), np.arctan2(y, x)
        radial = jv(self._m[:, None], self._alpha[:, None] * r[None, :] / self.R)
        out = self._amp[:, None] * radial * self._angular(th)
        out[:, r > self.R] = 0.0
        return out

    def grad(self, x, y) -> np.ndarray:
        """∇φ_k at points (x, y). Returns (K, 2, P) with Cartesian components."""
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        r, th = np.hypot(x, y), np.arctan2(y, x)
        r_safe = np.where(r == 0.0, 1e-15, r)
        arg = self._alpha[:, None] * r_safe[None, :] / self.R
        d_r = self._amp[:, None] * (self._alpha[:, None] / self.R) * jvp(self._m[:, None], arg) * self._angular(th)
        d_t = self._amp[:, None] * jv(self._m[:, None], arg) * self._angular_deriv(th) / r_safe[None, :]
        c, s = np.cos(th)[None, :], np.sin(th)[None, :]
        gx, gy = d_r * c - d_t * s, d_r * s + d_t * c
        out = np.stack([gx, gy], axis=1)
        out[:, :, r > self.R] = 0.0
        return out

    # ---- drive -----------------------------------------------------------
    def _pressure_coupling(self, weight, n_r: int = 192, n_t: int = 256) -> np.ndarray:
        """κ_k = ∫ w(x, y) φ_k dA by Gauss–Legendre in r and the trapezoid rule in θ."""
        xg, wg = np.polynomial.legendre.leggauss(n_r)
        r = (xg + 1.0) * 0.5 * self.R
        w_r = wg * 0.5 * self.R * r
        th = np.arange(n_t) * TWO_PI / n_t
        rr, tt = np.meshgrid(r, th, indexing="ij")
        X, Y = rr * np.cos(tt), rr * np.sin(tt)
        w = weight(X, Y)
        phi = self.shape(X.ravel(), Y.ravel()).reshape(self.n_modes, n_r, n_t)
        return np.einsum("kij,ij,i->k", phi, w, w_r) * (TWO_PI / n_t)

    def _coupling(self, drive: dict) -> np.ndarray:
        kind = drive.get("type")
        if kind == "uniform":
            return self._pressure_coupling(lambda X, Y: np.ones_like(X))
        if kind == "gaussian":
            x0, y0, wd = float(drive["x"]), float(drive["y"]), float(drive["width"])
            return self._pressure_coupling(lambda X, Y: np.exp(-((X - x0) ** 2 + (Y - y0) ** 2) / (2 * wd ** 2)))
        if kind == "point":
            return self.shape([drive["x"]], [drive["y"]])[:, 0]
        raise ValueError(f"unknown membrane drive type: {kind!r}")

    # ---- observables ------------------------------------------------------
    def grid(self, n: int):
        g = np.linspace(-self.R, self.R, n)
        X, Y = np.meshgrid(g, g, indexing="xy")
        return X, Y

    def sand_domain(self) -> dict:
        return {"type": "disk", "R": self.R}

    def observables(self, grid_n: int = 81, **kw) -> list[Observable]:
        X, Y = self.grid(grid_n)
        B = self.shape(X.ravel(), Y.ravel())
        coords = np.stack([X.ravel(), Y.ravel()], axis=1)
        shp = (grid_n, grid_n)
        return [
            Observable("displacement_ms", coords, B, "q", "m^2", shp),
            Observable("velocity_ms", coords, B, "qdot", "m^2/s^2", shp),
            Observable("acceleration_ms", coords, B, "qddot", "m^2/s^4", shp),
        ]


# --------------------------------------------------------------------------
# Chordophone
# --------------------------------------------------------------------------
class StringHarp(Body):
    """A bank of ideal (optionally stiff) strings, one per fundamental.

    For a string of length L, linear density μ, tuned to f0:
      φ_n(x) = √(2/(μL)) sin(nπx/L),  f_n = n f0 √(1 + B n²)
    (B = 0 for an ideal string; B > 0 gives piano-like inharmonicity.)
    The drive is a point force (newton) at x_d = drive_pos · L on every string.
    Strings whose partials coincide with partials of the sound resonate
    together: sympathetic resonance, as on a piano with the damper pedal held.
    """
    kind = "string_harp"

    def __init__(self, f0s, *, length: float = 0.65, mu: float = 1.0e-3, B: float = 0.0,
                 n_harmonics: int = 12, Q: float | None = 400.0, gamma: float | None = None,
                 drive_pos: float = 0.13, f_max: float | None = None):
        self.f0s = np.asarray(f0s, float)
        self.L, self.mu, self.B, self.drive_pos = float(length), float(mu), float(B), float(drive_pos)
        rows = []
        for s_idx, f0 in enumerate(self.f0s):
            for n in range(1, n_harmonics + 1):
                f = n * f0 * np.sqrt(1.0 + B * n * n)
                if f_max is not None and f > f_max:
                    break
                rows.append((s_idx, n, f))
        self._string = np.array([r[0] for r in rows])
        self._n = np.array([r[1] for r in rows])
        omega = TWO_PI * np.array([r[2] for r in rows])
        self._amp = np.sqrt(2.0 / (self.mu * self.L))
        coupling = self._amp * np.sin(self._n * np.pi * self.drive_pos)
        labels = [{"string": int(s), "f0_hz": float(self.f0s[s]), "n": int(n), "f_hz": float(f)} for s, n, f in rows]
        params = {"f0s_hz": self.f0s.tolist(), "length_m": self.L, "mu_kg_per_m": self.mu,
                  "tensions_N": (self.mu * (2 * self.L * self.f0s) ** 2).tolist(), "B": self.B,
                  "n_harmonics": n_harmonics, "Q": Q, "gamma": gamma, "drive_pos": self.drive_pos, "f_max": f_max}
        super().__init__(omega, _damping(omega, Q, gamma), coupling, labels, params)

    @classmethod
    def chromatic(cls, low_midi: int, high_midi: int, **kw) -> "StringHarp":
        midi = np.arange(low_midi, high_midi + 1)
        return cls(440.0 * 2.0 ** ((midi - 69) / 12.0), **kw)

    def string_energy(self, mode_energy: np.ndarray) -> np.ndarray:
        """Sum per-mode energy (…, K) into per-string energy (…, S)."""
        me = np.asarray(mode_energy, float)
        out = np.zeros(me.shape[:-1] + (self.f0s.size,))
        for s in range(self.f0s.size):
            out[..., s] = me[..., self._string == s].sum(axis=-1)
        return out

    def resonance_index(self, mode_energy: np.ndarray) -> np.ndarray:
        """Per-string energy divided by that string's energy at resonance under a unit sinusoidal force.

        Raw energy favours low strings (at resonance E = κ²Q²/(2ω²)), so comparing
        strings needs this normalisation; the result is in N² (force amplitude squared
        that would give the same energy at the string's own fundamental).
        """
        e = self.string_energy(mode_energy)
        ref = np.zeros(self.f0s.size)
        for s in range(self.f0s.size):
            k = np.flatnonzero((self._string == s) & (self._n == 1))[0]
            Q = self.omega[k] / self.gamma[k]
            ref[s] = 0.5 * self.coupling[k] ** 2 * Q ** 2 / self.omega[k] ** 2
        return e / ref

    def observables(self, points_per_string: int = 64, **kw) -> list[Observable]:
        xs = np.linspace(0.0, self.L, points_per_string)
        S = self.f0s.size
        coords = np.stack([np.repeat(np.arange(S), points_per_string), np.tile(xs, S)], axis=1).astype(float)
        B = np.zeros((self.n_modes, S * points_per_string))
        for k in range(self.n_modes):
            s = self._string[k]
            B[k, s * points_per_string:(s + 1) * points_per_string] = self._amp * np.sin(self._n[k] * np.pi * xs / self.L)
        return [Observable("displacement_ms", coords, B, "q", "m^2", (S, points_per_string)),
                Observable("velocity_ms", coords, B, "qdot", "m^2/s^2", (S, points_per_string))]


# --------------------------------------------------------------------------
# Aerophone
# --------------------------------------------------------------------------
class AirColumn(Body):
    """Plane-wave air column with velocity-potential modes.

    Φ(x, t) = Σ a_n(t) ψ_n(x);  p = −ρ ∂Φ/∂t,  v = ∂Φ/∂x.
    Open ends get the unflanged end correction δ = 0.6133·a (Levine & Schwinger).
      open-open:   f_n = n c / (2 L_eff),        ψ_n ∝ sin(nπ(x+δ)/L_eff)      all harmonics
      closed-open: f_n = (2n−1) c / (4 L_eff),   ψ_n ∝ cos((2n−1)π x/(2 L_eff)) odd harmonics only
    Source: 'pressure' couples to ψ_n(x_s) (reed at a closed end),
            'velocity' couples to ψ_n'(x_s) (air jet at an open end).
    Amplitudes are in consistent but un-calibrated units.
    Kundt-tube powder collects where the particle velocity amplitude is smallest.
    """
    kind = "air_column"

    def __init__(self, length: float, *, radius: float = 0.0095, ends: str = "open-open",
                 c: float = 343.0, rho: float = 1.204, n_modes: int = 16, Q: float | None = 40.0,
                 gamma: float | None = None, source_pos: float = 0.0, source: str | None = None,
                 f_max: float | None = None):
        if ends not in ("open-open", "closed-open"):
            raise ValueError("ends must be 'open-open' or 'closed-open'")
        self.L, self.a, self.ends, self.c, self.rho = float(length), float(radius), ends, float(c), float(rho)
        self.delta = 0.6133 * self.a
        if ends == "open-open":
            self.L_eff = self.L + 2 * self.delta
            harmonic = np.arange(1, n_modes + 1)
            freqs = harmonic * self.c / (2 * self.L_eff)
        else:
            self.L_eff = self.L + self.delta
            harmonic = 2 * np.arange(1, n_modes + 1) - 1
            freqs = harmonic * self.c / (4 * self.L_eff)
        keep = freqs <= f_max if f_max is not None else np.ones_like(freqs, bool)
        self._h, freqs = harmonic[keep], freqs[keep]
        self.source = source or ("velocity" if ends == "open-open" else "pressure")
        xs = float(source_pos) * self.L
        coupling = self.c ** 2 * (self.psi(np.array([xs]))[:, 0] if self.source == "pressure"
                                 else self.dpsi(np.array([xs]))[:, 0] * self.L_eff)
        omega = TWO_PI * freqs
        labels = [{"harmonic": int(h), "f_hz": float(f)} for h, f in zip(self._h, freqs)]
        params = {"length_m": self.L, "radius_m": self.a, "ends": ends, "c_m_per_s": self.c,
                  "rho_kg_per_m3": self.rho, "end_correction_m": self.delta, "L_eff_m": self.L_eff,
                  "n_modes": int(omega.size), "Q": Q, "gamma": gamma, "source": self.source,
                  "source_pos": float(source_pos), "f_max": f_max}
        super().__init__(omega, _damping(omega, Q, gamma), coupling, labels, params)

    def _k(self):
        return (self._h * np.pi / self.L_eff) if self.ends == "open-open" else (self._h * np.pi / (2 * self.L_eff))

    def psi(self, x) -> np.ndarray:
        x = np.ravel(x).astype(float)
        amp = np.sqrt(2.0 / self.L_eff)
        k = self._k()[:, None]
        if self.ends == "open-open":
            return amp * np.sin(k * (x[None, :] + self.delta))
        return amp * np.cos(k * x[None, :])

    def dpsi(self, x) -> np.ndarray:
        x = np.ravel(x).astype(float)
        amp = np.sqrt(2.0 / self.L_eff)
        k = self._k()[:, None]
        if self.ends == "open-open":
            return amp * k * np.cos(k * (x[None, :] + self.delta))
        return -amp * k * np.sin(k * x[None, :])

    def observables(self, points: int = 256, **kw) -> list[Observable]:
        x = np.linspace(0.0, self.L, points)
        coords = x[:, None]
        return [Observable("particle_velocity_ms", coords, self.dpsi(x), "q", "arb^2", (points,)),
                Observable("pressure_ms", coords, -self.rho * self.psi(x), "qdot", "arb^2", (points,))]


def body_from_config(cfg: dict) -> Body:
    """Build a body from a JSON-style dict (see README)."""
    cfg = dict(cfg)
    kind = cfg.pop("type")
    if kind == "membrane":
        if "f01" in cfg:
            return CircularMembrane.tuned(cfg.pop("f01"), cfg.pop("radius"), cfg.pop("sigma"), **cfg)
        return CircularMembrane(cfg.pop("radius"), cfg.pop("tension"), cfg.pop("sigma"), **cfg)
    if kind == "string_harp":
        if "midi_range" in cfg:
            lo, hi = cfg.pop("midi_range")
            return StringHarp.chromatic(lo, hi, **cfg)
        return StringHarp(cfg.pop("f0s"), **cfg)
    if kind == "air_column":
        return AirColumn(cfg.pop("length"), **cfg)
    if kind == "plate":
        from .plate import KirchhoffPlate
        return KirchhoffPlate(cfg.pop("a"), cfg.pop("b"), cfg.pop("h"), **cfg)
    if kind == "bar":
        from .bar import FreeBar
        if "f1" in cfg:
            return FreeBar.tuned(cfg.pop("f1"), **cfg)
        return FreeBar(cfg.pop("length"), cfg.pop("width"), cfg.pop("thickness"), **cfg)
    if kind == "timpani":
        from .timpani import Timpani
        return Timpani(**cfg)
    if kind == "cymbal":
        from .cymbal import VonKarmanDisk
        return VonKarmanDisk(**cfg)
    if kind == "faraday":
        from .faraday import FaradayTank
        return FaradayTank(**cfg)
    raise ValueError(f"unknown body type: {kind!r}")
