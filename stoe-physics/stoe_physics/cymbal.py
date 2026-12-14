"""Cymbals and gongs: a thin circular plate with von Kármán geometric nonlinearity.

Why nonlinear: struck hard, a thin plate's deflection becomes comparable to its
thickness. Bending then stretches the mid-surface, in-plane forces appear, and
these couple every mode to every other. Energy put in at a few low modes leaks
into ever higher ones (the "shimmer" that builds after a crash: wave turbulence).
A linear modal model cannot show this at all.

Model (von Kármán plate, Ritz discretisation):
    w(x, y, t) = Σ q_k(t) φ_k(x, y)          transverse, Kirchhoff bending modes
    u, v                                    in-plane displacements (Ritz basis)
    ε_xx = u_x + ½ w_x²,  ε_yy = v_y + ½ w_y²,  γ_xy = u_y + v_x + w_x w_y
    U_m  = ½ ∫ εᵀ D ε dA,  D = Eh/(1−ν²) [[1, ν, 0], [ν, 1, 0], [0, 0, (1−ν)/2]]

In-plane waves are far faster than bending waves, so u, v follow w quasi-statically:
for each w they minimise U_m (a linear solve with a pre-factorised matrix). By the
envelope theorem the modal force is then
    f_k = ∫ [N_xx w_x φ_k,x + N_yy w_y φ_k,y + N_xy (w_x φ_k,y + w_y φ_k,x)] dA,
cubic in q. Each mode obeys q̈_k + γ_k q̇_k + ω_k² q_k + f_k(q) = κ_k s(t), integrated with
RK4 on sub-steps fine enough for the highest mode; the energy
Σ ½(q̇² + ω²q²) + U_m is conserved when γ = 0 and s = 0 (tested).

Geometry: a flat disk of radius R. Supports: 'center_clamped' (a cymbal on its stand,
free rim) or 'edge_clamped' (used to validate against the classical large-deflection
result for a clamped plate, w₀/h + 0.488 (w₀/h)³ = p a⁴ / (64 D h), Timoshenko &
Woinowsky-Krieger). Not modelled: the dome and taper of a real cymbal (which add a
quadratic nonlinearity), and the stand's damping felt.
"""
from __future__ import annotations

import numpy as np
from numpy.polynomial import legendre as Lg
from scipy.linalg import cho_factor, cho_solve, eigh, null_space

from .bodies import Body, Observable, TWO_PI


def _leg(N, x):
    norm = np.sqrt((2 * np.arange(N + 1) + 1) / 2.0)
    C = np.diag(norm)
    return Lg.legval(x, C), Lg.legval(x, Lg.legder(C, 1, axis=0)), Lg.legval(x, Lg.legder(C, 2, axis=0))


class _Basis:
    """Tensor Legendre basis on the disk, optionally multiplied by a boundary factor (1 − ρ²)^p."""

    def __init__(self, N, R, power):
        self.N, self.R, self.p = N, R, power

    def eval(self, x, y):
        """Values and derivatives (B, Bx, By, Bxx, Byy, Bxy), each (nb, P)."""
        R, p = self.R, self.p
        Px, Px1, Px2 = _leg(self.N, x / R)
        Py, Py1, Py2 = _leg(self.N, y / R)
        Px1, Px2, Py1, Py2 = Px1 / R, Px2 / R ** 2, Py1 / R, Py2 / R ** 2
        o = lambda a, b: np.einsum("ip,jp->ijp", a, b).reshape(-1, x.size)
        L, Lx, Ly, Lxx, Lyy, Lxy = o(Px, Py), o(Px1, Py), o(Px, Py1), o(Px2, Py), o(Px, Py2), o(Px1, Py1)
        if p == 0:
            return L, Lx, Ly, Lxx, Lyy, Lxy
        s = 1.0 - (x * x + y * y) / R ** 2
        sx, sy = -2 * x / R ** 2, -2 * y / R ** 2
        sxx = syy = -2 / R ** 2
        g = s ** p
        gx, gy = p * s ** (p - 1) * sx, p * s ** (p - 1) * sy
        if p == 1:
            gxx = np.full_like(x, sxx); gyy = np.full_like(y, syy); gxy = np.zeros_like(x)
        else:
            gxx = p * (p - 1) * s ** (p - 2) * sx * sx + p * s ** (p - 1) * sxx
            gyy = p * (p - 1) * s ** (p - 2) * sy * sy + p * s ** (p - 1) * syy
            gxy = p * (p - 1) * s ** (p - 2) * sx * sy
        return (g * L, gx * L + g * Lx, gy * L + g * Ly, gxx * L + 2 * gx * Lx + g * Lxx,
                gyy * L + 2 * gy * Ly + g * Lyy, gxy * L + gx * Ly + gy * Lx + g * Lxy)


def disk_quadrature(R, n_r, n_t):
    xg, wg = Lg.leggauss(n_r)
    r = (xg + 1) * 0.5 * R; wr = wg * 0.5 * R * r
    th = (np.arange(n_t) + 0.5) * TWO_PI / n_t
    rr, tt = np.meshgrid(r, th, indexing="ij")
    w = (wr[:, None] * np.full(n_t, TWO_PI / n_t)[None, :]).ravel()
    return (rr * np.cos(tt)).ravel(), (rr * np.sin(tt)).ravel(), w


class VonKarmanDisk(Body):
    kind = "cymbal"
    supports_oversample = False

    def __init__(self, radius: float = 0.2, h: float = 0.001, *, E: float = 1.1e11, rho: float = 8600.0, nu: float = 0.33,
                 support: str = "center_clamped", degree: int = 12, inplane_degree: int = 10, n_modes: int = 24,
                 Q: float = 400.0, f_max: float | None = None, strike: dict | None = None,
                 dome_height: float = 0.0, bell_height: float = 0.0, bell_radius: float = 0.25, edge_thickness_ratio: float = 1.0):
        if support not in ("center_clamped", "edge_clamped"):
            raise ValueError("support must be 'center_clamped' or 'edge_clamped'")
        self.R, self.h, self.E, self.rho, self.nu, self.support = float(radius), float(h), float(E), float(rho), float(nu), support
        self.D = self.E * self.h ** 3 / (12 * (1 - self.nu ** 2)); self.rho_h = self.rho * self.h
        self.Hd, self.Hb, self.rb, self.taper = float(dome_height), float(bell_height), float(bell_radius) * self.R, float(edge_thickness_ratio)
        edge = support == "edge_clamped"
        self.wb = _Basis(degree, self.R, 2 if edge else 0)
        self.ib = _Basis(inplane_degree, self.R, 1 if edge else 0)
        # quadrature exact enough for products of the bases
        self.qx, self.qy, self.qw = disk_quadrature(self.R, int(1.6 * degree) + 8, 3 * degree + 16)
        W = self.qw
        # thickness may taper toward the rim: h(r) = h·(1 − (1 − ratio)·r²/R²)
        rho2 = (self.qx ** 2 + self.qy ** 2) / self.R ** 2
        self.hq = self.h * (1 - (1 - self.taper) * rho2)
        Dq = self.E * self.hq ** 3 / (12 * (1 - self.nu ** 2))
        self.Dm = self.E * self.hq / (1 - self.nu ** 2)                      # membrane stiffness at each point
        # initial (stress-free) shape of the cymbal: a shallow dome plus a bell
        self.w0x, self.w0y = self._w0_slope(self.qx, self.qy)

        B, Bx, By, Bxx, Byy, Bxy = self.wb.eval(self.qx, self.qy)
        M = (B * (W * self.rho * self.hq)) @ B.T
        WD = W * Dq
        K = ((Bxx * WD) @ Bxx.T + (Byy * WD) @ Byy.T + self.nu * ((Bxx * WD) @ Byy.T + (Byy * WD) @ Bxx.T)
             + 2 * (1 - self.nu) * (Bxy * WD) @ Bxy.T)

        # in-plane field: [u; v] coefficients X; strains at the quadrature points = G X
        I, Ix, Iy = self.ib.eval(self.qx, self.qy)[:3]
        ni = I.shape[0]
        zero = np.zeros_like(Ix)
        self.G = [np.concatenate([Ix, zero]), np.concatenate([zero, Iy]), np.concatenate([Iy, Ix])]   # ε_xx, ε_yy, γ_xy rows
        Kin = self._inplane_matrix()
        if not edge:   # remove in-plane rigid motions: u = v = 0 and no rotation at the centre
            c0 = self.ib.eval(np.array([0.0]), np.array([0.0]))
            cons = np.stack([np.concatenate([c0[0][:, 0], np.zeros(ni)]), np.concatenate([np.zeros(ni), c0[0][:, 0]]),
                             np.concatenate([c0[2][:, 0], -c0[1][:, 0]])])
            self.Zi = null_space(cons)
        else:
            self.Zi = np.eye(2 * ni)
        Kz = self.Zi.T @ Kin @ self.Zi
        kw_, KU = np.linalg.eigh(Kz)                       # the square basis on a disk is nearly dependent: keep well-conditioned directions
        kk = kw_ > 1e-10 * kw_.max()
        self.Zi = self.Zi @ KU[:, kk]
        self.Kin = cho_factor(self.Zi.T @ Kin @ self.Zi)

        # curvature couples bending to stretching already at small amplitude (shallow-shell / Marguerre):
        # ε_lin = [w0_x w_x, w0_y w_y, w0_x w_y + w0_y w_x]. Condensing the in-plane field gives an extra stiffness.
        Kc = np.zeros_like(K)
        if self.Hd != 0 or self.Hb != 0:
            Ex, Ey, Es = self.w0x * Bx, self.w0y * By, self.w0x * By + self.w0y * Bx       # (nb, P)
            DEx, DEy, DEs = self._Dmul(Ex, Ey, Es)
            Kmm = (Ex * W) @ DEx.T + (Ey * W) @ DEy.T + (Es * W) @ DEs.T
            Cb = self.G[0] @ (W * DEx).T + self.G[1] @ (W * DEy).T + self.G[2] @ (W * DEs).T    # (2ni, nb)
            Cz = self.Zi.T @ Cb
            Kc = Kmm - Cz.T @ cho_solve(self.Kin, Cz)
            Kc = 0.5 * (Kc + Kc.T)

        if not edge:   # bolt at the centre: w = w_x = w_y = 0
            c = self.wb.eval(np.array([0.0]), np.array([0.0]))
            Z = null_space(np.stack([c[0][:, 0], c[1][:, 0], c[2][:, 0]]))
        else:
            Z = np.eye(B.shape[0])
        # drop directions with (numerically) no mass, then solve a standard eigenproblem
        Mz, Kz = Z.T @ M @ Z, Z.T @ (K + Kc) @ Z
        mw, MU = np.linalg.eigh(Mz)
        keep = mw > 1e-10 * mw.max()
        T = MU[:, keep] / np.sqrt(mw[keep])
        lam, Y = eigh(T.T @ Kz @ T, subset_by_index=[0, min(n_modes, int(keep.sum())) - 1])
        V = T @ Y
        omega = np.sqrt(np.maximum(lam, 0.0))
        if f_max is not None:
            sel = omega / TWO_PI <= f_max; omega, V = omega[sel], V[:, sel]
        self.coef = (Z @ V).T                                  # (K, nb), mass-normalised
        self.phx, self.phy = self.coef @ Bx, self.coef @ By       # mode slopes at the quadrature points
        self.KcM = self.coef @ Kc @ self.coef.T                   # the curvature stiffness in modal coordinates (already in ω²)
        self.strike = strike or {"r": 0.85, "theta": 0.0}
        labels = [{"index": i, "f_hz": float(w / TWO_PI), "lambda": float(w * self.R ** 2 * np.sqrt(self.rho_h / self.D))} for i, w in enumerate(omega)]
        params = {"radius_m": self.R, "h_m": self.h, "E_Pa": self.E, "rho": self.rho, "nu": self.nu, "support": support,
                  "degree": degree, "inplane_degree": inplane_degree, "Q": Q, "strike": self.strike,
                  "dome_height_m": self.Hd, "bell_height_m": self.Hb, "bell_radius_m": self.rb, "edge_thickness_ratio": self.taper,
                  "model": "von Kármán / Marguerre shallow shell, quasi-static in-plane"}
        super().__init__(omega, omega / Q, np.zeros_like(omega), labels, params)
        r0, t0 = self.strike["r"] * self.R, self.strike["theta"]
        self.coupling = self.shape([r0 * np.cos(t0)], [r0 * np.sin(t0)])[:, 0]

    @classmethod
    def crash(cls, **kw):
        """A 16-inch crash cymbal: 40.6 cm, 2.2 cm dome rise, 1.4 cm bell over a quarter of the radius,
        1.1 mm at the bell thinning to 0.7 mm at the rim (typical published profiles)."""
        args = dict(radius=0.203, h=0.0011, dome_height=0.022, bell_height=0.014, bell_radius=0.25, edge_thickness_ratio=0.64)
        args.update(kw)
        return cls(**args)

    def w0(self, x, y):
        r = np.hypot(x, y)
        bell = np.where(r < self.rb, (1 - (r / self.rb) ** 2) ** 2, 0.0)
        return self.Hd * (1 - (r / self.R) ** 2) + self.Hb * bell

    def _w0_slope(self, x, y):
        r2 = x * x + y * y
        inside = r2 < self.rb ** 2
        g = -2 * self.Hd / self.R ** 2 + np.where(inside, -4 * self.Hb / self.rb ** 2 * (1 - r2 / self.rb ** 2), 0.0)
        return g * x, g * y                                    # d w0/dx = g·x, d w0/dy = g·y

    def _Dmul(self, ex, ey, es):
        Dm, nu = self.Dm, self.nu
        return Dm * (ex + nu * ey), Dm * (ey + nu * ex), Dm * 0.5 * (1 - nu) * es

    def _inplane_matrix(self):
        Gx, Gy, Gs = self.G; W = self.qw * self.Dm; nu = self.nu
        return (Gx * W) @ Gx.T + (Gy * W) @ Gy.T + nu * ((Gx * W) @ Gy.T + (Gy * W) @ Gx.T) + 0.5 * (1 - nu) * (Gs * W) @ Gs.T

    # ---- nonlinear force --------------------------------------------------
    def membrane(self, q):
        """In-plane resultants N (3, P), total slopes and the full stretching energy for modal amplitudes q."""
        wx, wy = q @ self.phx, q @ self.phy
        e = np.stack([self.w0x * wx + 0.5 * wx * wx, self.w0y * wy + 0.5 * wy * wy, self.w0x * wy + self.w0y * wx + wx * wy])
        W = self.qw
        Ne = np.stack(self._Dmul(*e))
        rhs = (self.G[0] @ (W * Ne[0]) + self.G[1] @ (W * Ne[1]) + self.G[2] @ (W * Ne[2]))
        X = -self.Zi @ cho_solve(self.Kin, self.Zi.T @ rhs)
        eps = e + np.stack([self.G[0].T @ X, self.G[1].T @ X, self.G[2].T @ X])
        N = np.stack(self._Dmul(*eps))
        Um = 0.5 * np.sum(W * (N[0] * eps[0] + N[1] * eps[1] + N[2] * eps[2]))
        return N, wx + self.w0x, wy + self.w0y, Um

    def force(self, q):
        """Nonlinear modal force (quadratic + cubic); the linear curvature stiffness is already in ω²."""
        N, sx, sy, _ = self.membrane(q)
        W = self.qw
        f = self.phx @ (W * (N[0] * sx + N[2] * sy)) + self.phy @ (W * (N[1] * sy + N[2] * sx))
        return f - self.KcM @ q

    def energy_total(self, q, qd):
        return 0.5 * np.sum(qd ** 2 + self.omega ** 2 * q ** 2) + self.membrane(q)[3] - 0.5 * q @ self.KcM @ q

    # ---- shapes -----------------------------------------------------------
    def shape(self, x, y):
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        out = self.coef @ self.wb.eval(x, y)[0]
        out[:, np.hypot(x, y) > self.R] = 0.0
        return out

    def grad(self, x, y):
        x, y = np.ravel(x).astype(float), np.ravel(y).astype(float)
        e = self.wb.eval(x, y)
        out = np.stack([self.coef @ e[1], self.coef @ e[2]], axis=1)
        out[:, :, np.hypot(x, y) > self.R] = 0.0
        return out

    def static_deflection(self, pressure: float, iters: int = 60):
        """Large-deflection static response to uniform pressure (Newton on the modal equations)."""
        F = pressure * (self.coef @ self.wb.eval(self.qx, self.qy)[0]) @ self.qw
        q = F / self.omega ** 2
        for _ in range(iters):
            r = self.omega ** 2 * q + self.force(q) - F
            Jd = np.empty((len(q), len(q))); eps = 1e-7 * max(np.abs(q).max(), 1e-12)
            f0 = self.force(q)
            for j in range(len(q)):
                dq = np.zeros_like(q); dq[j] = eps; Jd[:, j] = (self.force(q + dq) - f0) / eps
            dq = np.linalg.solve(np.diag(self.omega ** 2) + Jd, -r)
            q += dq
            if np.abs(dq).max() < 1e-12 * np.abs(q).max():
                break
        return q

    # ---- simulation ---------------------------------------------------------
    def make_engine(self, keep, sr, seed):
        return VonKarmanBank(self, keep, sr)

    def sand_domain(self):
        return {"type": "disk", "R": self.R, "edge": "fall" if self.support == "center_clamped" else "reflect"}

    def grid(self, n):
        g = np.linspace(-self.R, self.R, n)
        return np.meshgrid(g, g, indexing="xy")

    def observables(self, grid_n: int = 81, **kw):
        X, Y = self.grid(grid_n)
        B = self.shape(X.ravel(), Y.ravel())
        coords = np.stack([X.ravel(), Y.ravel()], axis=1)
        return [Observable("displacement_ms", coords, B, "q", "m^2", (grid_n, grid_n)),
                Observable("velocity_ms", coords, B, "qdot", "m^2/s^2", (grid_n, grid_n)),
                Observable("acceleration_ms", coords, B, "qddot", "m^2/s^4", (grid_n, grid_n))]


class VonKarmanBank:
    """Same interface as ModalBank; integrates the coupled nonlinear modal equations with RK4.

    The plate's modes lie far below the audio rate, so the equations are integrated on a
    coarser internal grid (step h with ω_max·h ≤ 0.5) after a band-limiting FIR on the drive,
    and the states are interpolated back to the audio rate. This delays the output by one
    internal step (a fraction of a millisecond), reported as `latency` in samples.
    """

    def __init__(self, body: VonKarmanDisk, keep, sr, max_wh: float = 0.25):
        from scipy import signal as _sig
        self.b, self.keep = body, np.asarray(keep)
        self.omega, self.gamma, self.coupling = body.omega[keep], body.gamma[keep], body.coupling[keep]
        self.sr = float(sr)
        self.dec = max(1, int(np.floor(self.sr * max_wh / self.omega.max())))
        self.h = self.dec / self.sr
        self.fir = _sig.firwin(8 * self.dec + 1, 0.8 / self.dec) if self.dec > 1 else np.array([1.0])
        self._sig = _sig
        self.latency = self.dec
        self.reset()

    @property
    def n_modes(self):
        return self.omega.size

    def reset(self):
        self.q = np.zeros(self.n_modes); self.v = np.zeros(self.n_modes)
        self.s_prev = 0.0; self.zi = np.zeros(self.fir.size - 1); self.phase = 0
        self.prev_state = (self.q.copy(), self.v.copy())

    def _f(self, q):
        full = np.zeros(self.b.n_modes); full[self.keep] = q
        return self.b.force(full)[self.keep]

    def _acc(self, q, v, s):
        return self.coupling * s - self.gamma * v - self.omega ** 2 * q - self._f(q)

    def _step(self, q, v, s0, s1):
        h = self.h; sm = 0.5 * (s0 + s1)
        k1q, k1v = v, self._acc(q, v, s0)
        k2q, k2v = v + 0.5 * h * k1v, self._acc(q + 0.5 * h * k1q, v + 0.5 * h * k1v, sm)
        k3q, k3v = v + 0.5 * h * k2v, self._acc(q + 0.5 * h * k2q, v + 0.5 * h * k2v, sm)
        k4q, k4v = v + h * k3v, self._acc(q + h * k3q, v + h * k3v, s1)
        return q + h / 6 * (k1q + 2 * k2q + 2 * k3q + k4q), v + h / 6 * (k1v + 2 * k2v + 2 * k3v + k4v)

    def process(self, s):
        s = np.asarray(s, float).ravel()
        if self.dec > 1:
            s, self.zi = self._sig.lfilter(self.fir, [1.0], s, zi=self.zi)
        Q = np.empty((self.n_modes, s.size)); V = np.empty_like(Q)
        q, v = self.q, self.v
        pq, pv = self.prev_state
        for i in range(s.size):
            if self.phase == 0:                          # advance one internal step
                pq, pv = q, v
                q, v = self._step(q, v, self.s_prev, s[i])
                self.s_prev = s[i]
            frac = self.phase / self.dec                 # output lags one internal step
            Q[:, i] = pq + (q - pq) * frac; V[:, i] = pv + (v - pv) * frac
            self.phase = (self.phase + 1) % self.dec
        if not (np.all(np.isfinite(q)) and np.all(np.isfinite(v))):
            raise FloatingPointError("the nonlinear plate integration diverged: the strike is too strong for the step "
                                     "(stiffening raises the effective frequency); lower the drive or max_wh")
        self.q, self.v, self.prev_state = q, v, (pq, pv)
        return Q, V

    def acceleration(self, q, qd, s):
        # exact on the internal grid would need a force evaluation per audio sample; the output is
        # interpolated between internal steps anyway, so differentiate q̇ on that grid instead
        return np.gradient(qd, 1.0 / self.sr, axis=1)

    def energy(self, q, qd):
        return 0.5 * (qd ** 2 + (self.omega ** 2)[:, None] * q ** 2)
