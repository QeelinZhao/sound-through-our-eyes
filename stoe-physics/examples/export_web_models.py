"""Export the timpani and cymbal models for the web stage (stoe-stage/models.json).

The browser cannot afford to rebuild these models (Hankel integrals, Ritz eigenproblems,
in-plane solves), so the Python core computes them once and the web stage integrates
the exported modal equations, exactly as the core would.

Timpani: frequencies, damping (radiation + internal), mode shapes as radial tables, and
the participation factor at the strike point.
Cymbal: frequencies, damping, mode shapes sampled on a polar grid, and the von Kármán
nonlinearity reduced to a cubic tensor  f_k = Σ_{p≤q} Σ_r A[k, pq, r] q_p q_q q_r,
checked here against the full quadrature force.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from scipy.linalg import cho_solve
from scipy.special import jv

from stoe_physics.cymbal import VonKarmanDisk
from stoe_physics.timpani import Timpani

OUT = Path(__file__).resolve().parents[2] / "stoe-stage" / "models.json"
RT, NR, NT = 128, 18, 72


def timpani_export():
    tp = Timpani()
    modes = []
    rr = np.linspace(0, 1, RT)
    for k, (m, n, orient, w, g, v, alphas, amps) in enumerate(tp._rows):
        radial = sum(v[i] * amps[i] * jv(m, alphas[i] * rr) for i in range(len(v)))
        modes.append({"m": int(m), "n": int(n), "orient": orient, "f": float(w / (2 * np.pi)), "gamma": float(g),
                      "Q": float(w / g), "fVac": tp.labels[k]["f_vacuum_hz"], "kappa": float(tp.coupling[k]),
                      "radial": [round(float(x), 6) for x in radial], "radialMax": float(np.abs(radial).max())})
    return {"R": tp.R, "sigma": tp.sigma, "kettleVolume": tp.V, "tension": float(tp.T), "f11": float(tp.params["f11_target_hz"]),
            "strike": tp.strike, "modes": modes,
            "note": "Rayleigh air loading on both faces, radiation from the top, lumped kettle stiffness; tuned to D3."}


def cymbal_tensor(p: VonKarmanDisk):
    """A[k, pair(p,q), r] with f_k = Σ_pairs Σ_r A q_p q_q q_r (pairs p ≤ q)."""
    K = p.n_modes
    pairs = [(a, b) for a in range(K) for b in range(a, K)]
    W, Dm, nu = p.qw, p.Dm, p.nu
    A = np.zeros((K, len(pairs), K))
    for ip, (a, b) in enumerate(pairs):
        # strain from the pair: ½(w_x² ...) is quadratic; the pair's share for q_a q_b
        mult = 1.0 if a == b else 2.0
        ex = 0.5 * mult * p.phx[a] * p.phx[b]
        ey = 0.5 * mult * p.phy[a] * p.phy[b]
        es = 0.5 * mult * (p.phx[a] * p.phy[b] + p.phx[b] * p.phy[a])
        e = np.stack([ex, ey, es])
        Ne = Dm * np.stack([e[0] + nu * e[1], e[1] + nu * e[0], 0.5 * (1 - nu) * e[2]])
        rhs = p.G[0] @ (W * Ne[0]) + p.G[1] @ (W * Ne[1]) + p.G[2] @ (W * Ne[2])
        X = -p.Zi @ cho_solve(p.Kin, p.Zi.T @ rhs)
        eps = e + np.stack([p.G[0].T @ X, p.G[1].T @ X, p.G[2].T @ X])
        N = Dm * np.stack([eps[0] + nu * eps[1], eps[1] + nu * eps[0], 0.5 * (1 - nu) * eps[2]])
        # f_k gets  ∫ N_xx w_x φk_x + N_yy w_y φk_y + N_xy (w_x φk_y + w_y φk_x), with w_x = Σ_r q_r φr_x
        A[:, ip, :] = (p.phx * (W * N[0])) @ p.phx.T + (p.phy * (W * N[1])) @ p.phy.T + (p.phx * (W * N[2])) @ p.phy.T + (p.phy * (W * N[2])) @ p.phx.T
    # A[k, pair, r] above was built as Σ_Q (φk · N_pair · φr); reorder so the last index is r
    return A, pairs


def quadratic_tensor(p: VonKarmanDisk, pairs):
    """B[k, pair] with the even part of the force  (f(q) + f(−q))/2 = Σ_pairs B q_p q_q  (curvature only)."""
    K = p.n_modes
    Q2 = lambda q: 0.5 * (p.force(q) + p.force(-q))
    s = 1e-4                                  # exact for a quadratic form; the scale only avoids round-off
    E = np.eye(K) * s
    Bm = np.zeros((K, len(pairs)))
    diag = [Q2(E[a]) / s ** 2 for a in range(K)]
    for ip, (a, b) in enumerate(pairs):
        Bm[:, ip] = diag[a] if a == b else (Q2(E[a] + E[b]) / s ** 2 - diag[a] - diag[b])
    return Bm


def cymbal_export():
    p = VonKarmanDisk.crash(n_modes=12, Q=600)
    A, pairs = cymbal_tensor(p)
    Bq = quadratic_tensor(p, pairs)
    rng = np.random.default_rng(0)
    for _ in range(5):                     # the tensors reproduce the full force
        q = rng.standard_normal(p.n_modes) * 3e-4
        qq = np.array([q[a] * q[b] for a, b in pairs])
        f_t = Bq @ qq + np.einsum("kpr,p,r->k", A, qq, q)
        f = p.force(q)
        assert np.abs(f_t - f).max() < 1e-6 * np.abs(f).max(), np.abs(f_t - f).max() / np.abs(f).max()
    r = (np.arange(NR) + 0.5) / NR * p.R
    t = np.arange(NT) / NT * 2 * np.pi
    rr, tt = np.meshgrid(r, t, indexing="ij")
    shapes = p.shape((rr * np.cos(tt)).ravel(), (rr * np.sin(tt)).ravel())
    smax = np.abs(shapes).max(axis=1)
    modes = [{"f": float(p.freqs[k]), "gamma": float(p.gamma[k]), "kappa": float(p.coupling[k]), "lambda": p.labels[k]["lambda"],
              "shape": [round(float(x / smax[k]), 5) for x in shapes[k]], "shapeMax": float(smax[k])} for k in range(p.n_modes)]
    return {"R": p.R, "h": p.h, "E": p.E, "rho": p.rho, "nu": p.nu, "strike": p.strike, "grid": {"NR": NR, "NT": NT},
            "pairs": pairs, "A": [float("%.6g" % x) for x in A.ravel()], "Ashape": list(A.shape),
            "B": [float("%.6g" % x) for x in Bq.ravel()], "Bshape": list(Bq.shape),
            "profile": {"dome_height": p.Hd, "bell_height": p.Hb, "bell_radius": p.rb, "edge_thickness_ratio": p.taper},
            "modes": modes, "forceForTenThicknesses": 120.0,
            "note": "16-inch crash: shallow bronze shell (dome, bell, tapered thickness), centre clamped, free rim; Marguerre / von Kármán nonlinearity as exact quadratic + cubic tensors of a 12-mode Ritz model (truncation exaggerates the nonlinear frequency shift; see README)."}


if __name__ == "__main__":
    data = {"version": 1, "timpani": timpani_export(), "cymbal": cymbal_export()}
    OUT.write_text(json.dumps(data, separators=(",", ":")))
    print("wrote", OUT, f"{OUT.stat().st_size / 1024:.0f} KB")
