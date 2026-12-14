"""Kirchhoff thin plate: the classic Chladni plate and violin/guitar top plates.

A rectangular plate of sides a × b, thickness h, Young's modulus E, density ρ,
Poisson ratio ν, bending stiffness D = E h³ / (12(1 − ν²)). Free plates have
no closed-form modes, so they are computed with the Rayleigh–Ritz method:

    w(x, y) = Σ c_ij P̃_i(2x/a) P̃_j(2y/b)       (normalised Legendre polynomials)

    T = ½ ∫ ρh ẇ² dA
    U = ½ D ∫ [w_xx² + w_yy² + 2ν w_xx w_yy + 2(1−ν) w_xy²] dA

Free edges are natural boundary conditions of this energy, so no constraint is
needed for them. Supports are imposed exactly as linear constraints on c:

    'free'            three rigid-body modes, removed
    'center_pinned'   w(0,0) = 0           (two rocking modes, removed)
    'center_clamped'  w = w_x = w_y = 0 at the centre — the lab Chladni plate bolted to a shaker

Drives:
    {"type": "base"}               the support is shaken; s(t) is its acceleration (m/s²).
                                   In the support frame every point feels −ρh·s(t),
                                   so κ_k = −∫ ρh φ_k dA.
    {"type": "point", "x", "y"}    point force in newtons (e.g. a violin bridge foot).

Validated against Leissa (1969), free square plate, ν = 0.3: λ = ω a² √(ρh/D) =
13.468, 19.596, 24.270, 34.801 (tests/test_extra_bodies.py).
"""
from __future__ import annotations

import numpy as np
from numpy.polynomial import legendre as L
from scipy.linalg import eigh, null_space

from .bodies import Body, Observable, _damping, TWO_PI


def _legendre_tables(N: int, xi: np.ndarray):
    """Values and first/second derivatives of normalised Legendre P̃_0..P̃_N at xi: three (N+1, P) arrays."""
    norm = np.sqrt((2 * np.arange(N + 1) + 1) / 2.0)
    C = np.diag(norm)
    v0 = L.legval(xi, C)
    v1 = L.legval(xi, L.legder(C, 1, axis=0))
    v2 = L.legval(xi, L.legder(C, 2, axis=0))
    return v0, v1, v2


class KirchhoffPlate(Body):
    kind = "plate"

    def __init__(self, a: float, b: float, h: float, *, E: float = 70e9, rho: float = 2700.0,
                 nu: float = 0.33, support: str = "center_clamped", degree: int = 18,
                 n_modes: int = 40, Q: float | None = 300.0, gamma: float | None = None,
                 drive: dict | None = None, f_max: float | None = None):
        self.a, self.b, self.h = float(a), float(b), float(h)
        self.E, self.rho, self.nu = float(E), float(rho), float(nu)
        self.D = self.E * self.h ** 3 / (12.0 * (1.0 - self.nu ** 2))
        self.rho_h = self.rho * self.h
        self.N = int(degree)
        self.support = support
        N = self.N
        xq, wq = L.leggauss(N + 4)
        v0, v1, v2 = _legendre_tables(N, xq)
        A0 = (v0 * wq) @ v0.T
        A1 = (v1 * wq) @ v1.T
        A2 = (v2 * wq) @ v2.T
        A20 = (v2 * wq) @ v0.T            # ∫ P̃_i'' P̃_k
        A02 = A20.T
        sx, sy = 2.0 / self.a, 2.0 / self.b
        jac = self.a * self.b / 4.0
        M = self.rho_h * jac * np.kron(A0, A0)
        K = self.D * jac * (sx ** 4 * np.kron(A2, A0) + sy ** 4 * np.kron(A0, A2)
                            + self.nu * sx ** 2 * sy ** 2 * (np.kron(A20, A02) + np.kron(A02, A20))
                            + 2.0 * (1.0 - self.nu) * sx ** 2 * sy ** 2 * np.kron(A1, A1))

        constraints = {"free": [], "center_pinned": ["w"], "center_clamped": ["w", "wx", "wy"]}
        if support not in constraints:
            raise ValueError(f"support must be one of {list(constraints)}")
        rows = []
        z0, z1, _ = _legendre_tables(N, np.array([0.0]))
        for c in constraints[support]:
            if c == "w":
                rows.append(np.kron(z0[:, 0], z0[:, 0]))
            elif c == "wx":
                rows.append(sx * np.kron(z1[:, 0], z0[:, 0]))
            else:
                rows.append(sy * np.kron(z0[:, 0], z1[:, 0]))
        Z = null_space(np.array(rows)) if rows else np.eye(M.shape[0])
        n_rigid = {"free": 3, "center_pinned": 2, "center_clamped": 0}[support]
        lam, V = eigh(Z.T @ K @ Z, Z.T @ M @ Z, subset_by_index=[0, min(n_modes + n_rigid, Z.shape[1]) - 1])
        lam, V = lam[n_rigid:], V[:, n_rigid:]
        omega = np.sqrt(np.maximum(lam, 0.0))
        if f_max is not None:
            sel = omega / TWO_PI <= f_max
            omega, V = omega[sel], V[:, sel]
        self.coef = (Z @ V).T                     # (K, n_basis), mass-normalised: cᵀMc = 1
        self.drive = drive or {"type": "base"}
        labels = [{"index": i, "f_hz": float(w / TWO_PI),
                   "lambda": float(w * self.a ** 2 * np.sqrt(self.rho_h / self.D))} for i, w in enumerate(omega)]
        params = {"a_m": self.a, "b_m": self.b, "h_m": self.h, "E_Pa": self.E, "rho_kg_per_m3": self.rho,
                  "nu": self.nu, "D_Nm": self.D, "support": support, "degree": N, "Q": Q, "gamma": gamma,
                  "drive": self.drive, "f_max": f_max}
        super().__init__(omega, _damping(omega, Q, gamma), np.zeros_like(omega), labels, params)
        self.coupling = self._coupling(self.drive)

    # ---- mode shapes -----------------------------------------------------
    def _basis(self, x, y, dx: int = 0, dy: int = 0) -> np.ndarray:
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        tx = _legendre_tables(self.N, 2 * x / self.a)[dx] * (2 / self.a) ** dx
        ty = _legendre_tables(self.N, 2 * y / self.b)[dy] * (2 / self.b) ** dy
        return np.einsum("ip,jp->ijp", tx, ty).reshape(-1, x.size)

    def _inside(self, x, y):
        return (np.abs(np.ravel(x)) <= self.a / 2 + 1e-12) & (np.abs(np.ravel(y)) <= self.b / 2 + 1e-12)

    def shape(self, x, y) -> np.ndarray:
        out = self.coef @ self._basis(x, y)
        out[:, ~self._inside(x, y)] = 0.0
        return out

    def grad(self, x, y) -> np.ndarray:
        gx = self.coef @ self._basis(x, y, 1, 0)
        gy = self.coef @ self._basis(x, y, 0, 1)
        out = np.stack([gx, gy], axis=1)
        out[:, :, ~self._inside(x, y)] = 0.0
        return out

    def _coupling(self, drive: dict) -> np.ndarray:
        kind = drive.get("type")
        if kind == "base":
            # ∫ P̃_i P̃_j dA = (ab/4)·2 only for i = j = 0 (P̃_0 = 1/√2)
            return -self.rho_h * (self.a * self.b / 4.0) * 2.0 * self.coef[:, 0]
        if kind == "point":
            return self.shape([drive["x"]], [drive["y"]])[:, 0]
        raise ValueError(f"unknown plate drive type: {kind!r}")

    @property
    def base_excited(self) -> bool:
        return self.drive.get("type") == "base"

    # ---- observables & sand ----------------------------------------------
    def grid(self, n: int):
        gx = np.linspace(-self.a / 2, self.a / 2, n)
        gy = np.linspace(-self.b / 2, self.b / 2, n)
        return np.meshgrid(gx, gy, indexing="xy")

    def sand_domain(self) -> dict:
        return {"type": "rect", "a": self.a, "b": self.b, "edge": "fall"}

    def observables(self, grid_n: int = 81, **kw) -> list[Observable]:
        X, Y = self.grid(grid_n)
        B = self.shape(X.ravel(), Y.ravel())
        coords = np.stack([X.ravel(), Y.ravel()], axis=1)
        shp = (grid_n, grid_n)
        base = self.base_excited
        # displacement is relative to the support; velocity and acceleration are absolute
        # when the support moves, because that is what launches sand grains.
        return [
            Observable("displacement_ms", coords, B, "q", "m^2", shp),
            Observable("velocity_ms", coords, B, "qdot", "m^2/s^2", shp, "vel" if base else None),
            Observable("acceleration_ms", coords, B, "qddot", "m^2/s^4", shp, "accel" if base else None),
        ]
