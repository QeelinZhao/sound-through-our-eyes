"""Optical lever: a laser reflected by a small mirror glued to a vibrating surface.

Geometry: the beam travels straight down (−z) onto the surface z = u(x, y);
the screen is the plane z = L above the rest position. With surface slope
g = ∇u at the mirror, the unit normal is n ∝ (−g_x, −g_y, 1) and the
reflected beam is d − 2(d·n)n. Intersecting it with z = L gives the exact
spot position

    spot = −2 (L − u) g / (1 − |g|²)          (valid for |g| < 1)

which reduces to the familiar small-angle optical lever spot ≈ −2 L ∇u.
The factor 2 is the angle doubling on reflection.
"""
from __future__ import annotations

import numpy as np


def laser_spot(slope: np.ndarray, screen_distance: float, displacement=0.0, exact: bool = True) -> np.ndarray:
    """Spot position on the screen.

    slope : (..., 2) surface gradient at the mirror.
    screen_distance : L in metres.
    displacement : surface height u at the mirror (same leading shape), metres.
    """
    g = np.asarray(slope, float)
    if not exact:
        return -2.0 * screen_distance * g
    g2 = np.sum(g * g, axis=-1, keepdims=True)
    if np.any(g2 >= 1.0):
        raise ValueError("surface slope ≥ 1: the reflected beam no longer reaches the screen")
    u = np.asarray(displacement, float)
    if u.ndim == g.ndim - 1:
        u = u[..., None]
    return -2.0 * (screen_distance - u) * g / (1.0 - g2)
