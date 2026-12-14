"""Chladni sand on a vibrating membrane or plate.

Model (ballistic hopping, order-of-magnitude constants):
- A grain leaves the surface only where the peak acceleration exceeds g
  (dimensionless acceleration Γ = a_pk / g > 1, the standard threshold for
  vibrated granular matter). For a shaken plate this is the absolute
  acceleration, support motion included.
- It is launched with the local peak surface speed v and lands a horizontal
  distance ℓ ≈ v²/g away in a random direction, after a flight time
  τ ≈ √2 v / g.
- Many hops make a random walk with a position-dependent diffusion
  coefficient. Per axis, the displacement variance per unit time is
  ℓ² / (2τ) = v³ / (2√2 g).

Because each hop's length is set at its *launch* point, the walk is an Itô
process with no drift term. Grains therefore pile up where the diffusion
coefficient is smallest, i.e. on the nodal lines (v = 0), which is exactly
what Chladni figures show. Only the structure (D ∝ v³, threshold Γ > 1)
matters for the pattern; the prefactors set the speed of the process.

Edges: a clamped rim reflects grains (it is a nodal line, so grains also
collect along it). A free plate edge lets grains fall off, as on a real
Chladni plate; fallen grains become NaN.

Very light powders instead collect at antinodes, driven by acoustic
streaming; that is not modelled here.
"""
from __future__ import annotations

import numpy as np


def bilinear(field: np.ndarray, extent: float, x: np.ndarray, y: np.ndarray, extent_y: float | None = None) -> np.ndarray:
    """Sample a grid spanning [−extent, extent] × [−extent_y, extent_y] (row = y, column = x)."""
    ey = extent if extent_y is None else extent_y
    ny, nx = field.shape
    fx = (x + extent) / (2 * extent) * (nx - 1)
    fy = (y + ey) / (2 * ey) * (ny - 1)
    i0 = np.clip(np.floor(fx).astype(int), 0, nx - 2)
    j0 = np.clip(np.floor(fy).astype(int), 0, ny - 2)
    tx, ty = np.clip(fx - i0, 0, 1), np.clip(fy - j0, 0, 1)
    f00 = field[j0, i0]
    f10 = field[j0, i0 + 1]
    f01 = field[j0 + 1, i0]
    f11 = field[j0 + 1, i0 + 1]
    return (f00 * (1 - tx) * (1 - ty) + f10 * tx * (1 - ty) + f01 * (1 - tx) * ty + f11 * tx * ty)


class SandSimulator:
    """domain: {"type": "disk", "R": ..} or {"type": "rect", "a": .., "b": .., "edge": "fall" | "reflect"}."""

    def __init__(self, n: int, domain: dict | float, seed: int = 0, g: float = 9.81, max_step_frac: float = 0.02):
        if not isinstance(domain, dict):
            domain = {"type": "disk", "R": float(domain)}
        self.dom, self.g = domain, float(g)
        self.rng = np.random.default_rng(seed)
        if domain["type"] == "disk":
            self.ex = self.ey = float(domain["R"])
            r = self.ex * np.sqrt(self.rng.random(n))
            t = 2 * np.pi * self.rng.random(n)
            self.pos = np.stack([r * np.cos(t), r * np.sin(t)], axis=1)
        elif domain["type"] == "rect":
            self.ex, self.ey = 0.5 * float(domain["a"]), 0.5 * float(domain["b"])
            self.pos = (self.rng.random((n, 2)) * 2 - 1) * np.array([self.ex, self.ey])
        else:
            raise ValueError(f"unknown sand domain {domain['type']!r}")
        self.max_step = max_step_frac * min(self.ex, self.ey)

    @property
    def R(self):
        return self.ex

    def _confine(self):
        p = self.pos
        if self.dom["type"] == "disk":
            r = np.hypot(p[:, 0], p[:, 1])
            out = r > self.ex
            if self.dom.get("edge") == "fall":   # free rim (cymbal): grains fly off
                p[out] = np.nan
                return
            if np.any(out):  # specular reflection at the rim
                p[out] *= np.clip((2 * self.ex - r[out]) / r[out], 0.0, 1.0)[:, None]
            return
        lim = np.array([self.ex, self.ey])
        if self.dom.get("edge", "fall") == "fall":
            off = np.any(np.abs(p) > lim, axis=1)
            p[off] = np.nan
        else:
            over = np.abs(p) > lim
            p[over] = np.sign(p[over]) * (2 * np.broadcast_to(lim, p.shape)[over] - np.abs(p[over]))

    def step(self, velocity_ms: np.ndarray, acceleration_ms: np.ndarray, dt: float) -> np.ndarray:
        """Advance by dt seconds given mean-square surface velocity and acceleration grids."""
        alive = ~np.isnan(self.pos[:, 0])
        x, y = self.pos[alive, 0], self.pos[alive, 1]
        v = np.sqrt(2.0 * np.maximum(bilinear(velocity_ms, self.ex, x, y, self.ey), 0.0))
        a_pk = np.sqrt(2.0 * np.maximum(bilinear(acceleration_ms, self.ex, x, y, self.ey), 0.0))
        var = np.zeros(self.pos.shape[0])
        var[alive] = np.where(a_pk > self.g, v ** 3 / (2.0 * np.sqrt(2.0) * self.g), 0.0) * dt
        sigma_max = float(np.sqrt(var.max())) if var.size else 0.0
        n_sub = 1 if sigma_max <= self.max_step else int(min(64, np.ceil((sigma_max / self.max_step) ** 2)))
        sub = np.sqrt(var / n_sub)
        for _ in range(n_sub):
            self.pos += sub[:, None] * self.rng.standard_normal(self.pos.shape)
            self._confine()
        return self.pos
