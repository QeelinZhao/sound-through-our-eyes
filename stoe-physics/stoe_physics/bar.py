"""Free–free bars of variable thickness: marimba, xylophone, vibraphone, glockenspiel.

Euler–Bernoulli beam  ρA ẅ + (EI w'')'' = f,  free at both ends, solved by the
finite-element method with Hermite cubic elements (deflection and slope at each
node). The cross-section may vary along the bar, which is exactly how makers
tune bars: an arch is cut from the underside to pull the overtones onto
harmonic ratios (marimba 1 : 4 : 10, xylophone 1 : 3 : 6).

A uniform free bar has ratios 1 : 2.756 : 5.404 (βL = 4.7300, 7.8532, 10.9956,
roots of cos βL cosh βL = 1). Validated in tests/test_extra_bodies.py.

Real bars rest on cords near the nodes of the first mode (about 0.224 L from
each end); this barely changes the modes and is modelled as free–free.
The drive is a point force (newtons) at the mallet position.
"""
from __future__ import annotations

import numpy as np
from scipy.linalg import eigh
from scipy.optimize import least_squares

from .bodies import Body, Observable, _damping, TWO_PI

ROSEWOOD = {"E": 2.0e10, "rho": 1050.0}   # Honduras rosewood, along the grain (order of magnitude)
ALUMINIUM = {"E": 6.9e10, "rho": 2700.0}


def undercut_profile(h0: float, depth: float, half_width: float, power: float = 2.0):
    """Thickness h(u), u = x/L ∈ [0, 1]: an arch of relative depth `depth` and half-width `half_width` centred on the bar."""
    def h(u):
        d = np.abs(np.asarray(u, float) - 0.5)
        c = np.clip(np.cos(0.5 * np.pi * np.minimum(d / half_width, 1.0)), 0.0, None)
        return h0 * (1.0 - depth * c ** power)
    return h


def _beam_modes(length, width, thickness_fn, E, rho, n_el, n_modes):
    le = length / n_el
    u_mid = (np.arange(n_el) + 0.5) / n_el
    h = thickness_fn(u_mid)
    A, I = width * h, width * h ** 3 / 12.0
    n_dof = 2 * (n_el + 1)
    K = np.zeros((n_dof, n_dof))
    M = np.zeros((n_dof, n_dof))
    k_e = np.array([[12, 6 * le, -12, 6 * le], [6 * le, 4 * le ** 2, -6 * le, 2 * le ** 2],
                    [-12, -6 * le, 12, -6 * le], [6 * le, 2 * le ** 2, -6 * le, 4 * le ** 2]]) / le ** 3
    m_e = np.array([[156, 22 * le, 54, -13 * le], [22 * le, 4 * le ** 2, 13 * le, -3 * le ** 2],
                    [54, 13 * le, 156, -22 * le], [-13 * le, -3 * le ** 2, -22 * le, 4 * le ** 2]]) * le / 420.0
    for e in range(n_el):
        s = slice(2 * e, 2 * e + 4)
        K[s, s] += E * I[e] * k_e
        M[s, s] += rho * A[e] * m_e
    # Non-dimensionalise before solving: rotations scaled by the length, matrices by their
    # reference stiffness and mass. The raw matrices span ~20 orders of magnitude.
    T = np.ones(n_dof)
    T[1::2] = 1.0 / length
    k_ref = E * width * thickness_fn(np.array([0.5]))[0] ** 3 / 12.0 / length ** 3
    m_ref = rho * width * thickness_fn(np.array([0.5]))[0] * length
    Kn = (T[:, None] * K * T[None, :]) / k_ref
    Mn = (T[:, None] * M * T[None, :]) / m_ref
    lam, Vn = eigh(Kn, Mn)                       # full solve: more accurate than a subset solve
    lam, Vn = lam[2:n_modes + 2], Vn[:, 2:n_modes + 2]   # drop the two rigid-body modes
    V = T[:, None] * Vn / np.sqrt(m_ref)         # back to physical DOFs, mass-normalised
    return np.sqrt(np.maximum(lam * k_ref / m_ref, 0.0)), V


class FreeBar(Body):
    kind = "bar"

    def __init__(self, length: float, width: float, thickness, *, E: float = ROSEWOOD["E"],
                 rho: float = ROSEWOOD["rho"], n_elements: int = 240, n_modes: int = 8,
                 Q: float | None = 120.0, gamma: float | None = None, strike_pos: float = 0.5,
                 f_max: float | None = None, profile_desc: dict | None = None):
        self.L, self.w, self.E, self.rho = float(length), float(width), float(E), float(rho)
        self.thickness_fn = thickness if callable(thickness) else (lambda u, h=float(thickness): np.full_like(np.asarray(u, float), h))
        self.n_el = int(n_elements)
        omega, V = _beam_modes(self.L, self.w, self.thickness_fn, self.E, self.rho, self.n_el, n_modes)
        if f_max is not None:
            sel = omega / TWO_PI <= f_max
            omega, V = omega[sel], V[:, sel]
        self.V = V                                   # mass-normalised: Vᵀ M V = I
        self.x_nodes = np.linspace(0.0, self.L, self.n_el + 1)
        labels = [{"n": i + 1, "f_hz": float(w / TWO_PI), "ratio_to_f1": float(w / omega[0])} for i, w in enumerate(omega)]
        params = {"length_m": self.L, "width_m": self.w, "E_Pa": self.E, "rho_kg_per_m3": self.rho,
                  "n_elements": self.n_el, "Q": Q, "gamma": gamma, "strike_pos": strike_pos, "f_max": f_max,
                  "profile": profile_desc or {"type": "uniform" if not callable(thickness) else "custom"}}
        super().__init__(omega, _damping(omega, Q, gamma), np.zeros_like(omega), labels, params)
        self.coupling = self.shape([strike_pos * self.L])[:, 0]

    @classmethod
    def tuned(cls, f1: float, ratios=(4.0, 10.0), *, width: float = 0.05, h0: float = 0.022,
              length_guess: float = 0.40, material: dict = ROSEWOOD, **kw) -> "FreeBar":
        """Find an undercut arch that puts modes 2 and 3 at `ratios` × f1, then set the length for f1."""
        ratios = np.asarray(ratios, float)

        def ratio_err(p, n_el=120):
            depth, hw, power = p
            om, _ = _beam_modes(length_guess, width, undercut_profile(h0, depth, hw, power),
                                material["E"], material["rho"], n_el, 3)
            return om[1:3] / om[0] / ratios - 1.0

        # coarse grid (the objective has several valleys), then a local refinement
        grid = [(d, hw, pw) for d in np.linspace(0.0, 0.92, 12) for hw in np.linspace(0.1, 0.5, 12)
                for pw in (0.5, 1.0, 2.0, 3.0, 5.0)]
        start = min(grid, key=lambda p: float(np.sum(ratio_err(p, 60) ** 2)))
        best = least_squares(ratio_err, start, bounds=([0.0, 0.05, 0.3], [0.95, 0.5, 6.0]), diff_step=1e-3)
        depth, hw, power = best.x
        prof = undercut_profile(h0, depth, hw, power)
        om, _ = _beam_modes(length_guess, width, prof, material["E"], material["rho"], kw.get("n_elements", 240), 1)
        # with the profile fixed in relative coordinates, f ∝ 1/L²
        length = length_guess * np.sqrt(om[0] / TWO_PI / f1)
        desc = {"type": "undercut", "h0_m": h0, "depth": float(depth), "half_width": float(hw),
                "power": float(power), "target_ratios": ratios.tolist()}
        return cls(length, width, prof, E=material["E"], rho=material["rho"], profile_desc=desc, **kw)

    def shape(self, x) -> np.ndarray:
        """Deflection of each mode at positions x (metres), cubic Hermite interpolation."""
        x = np.clip(np.ravel(x).astype(float), 0.0, self.L)
        le = self.L / self.n_el
        e = np.minimum((x / le).astype(int), self.n_el - 1)
        xi = x / le - e
        N1 = 1 - 3 * xi ** 2 + 2 * xi ** 3
        N2 = le * (xi - 2 * xi ** 2 + xi ** 3)
        N3 = 3 * xi ** 2 - 2 * xi ** 3
        N4 = le * (-xi ** 2 + xi ** 3)
        V = self.V
        return (V[2 * e].T * N1 + V[2 * e + 1].T * N2 + V[2 * e + 2].T * N3 + V[2 * e + 3].T * N4)

    def observables(self, points: int = 200, **kw) -> list[Observable]:
        x = np.linspace(0.0, self.L, points)
        B = self.shape(x)
        return [Observable("displacement_ms", x[:, None], B, "q", "m^2", (points,)),
                Observable("velocity_ms", x[:, None], B, "qdot", "m^2/s^2", (points,))]
