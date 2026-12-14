"""Bank of independent driven, damped harmonic oscillators (modal coordinates).

Every mode k of a linear vibrating body obeys

    q̈_k + γ_k q̇_k + ω_k² q_k = κ_k · s(t)

where s(t) is the drive signal and κ_k the modal participation factor
(projection of the drive's spatial distribution onto the mode shape).

Discretisation is exact for an input that is linear between samples
(first-order hold): the 2×2 state equation is integrated with a matrix
exponential. There is no numerical damping and no frequency warping; with
γ = 0 the discrete update is an exact rotation of (q, q̇/ω), so oscillator
energy is conserved to round-off.

Blocks can be processed one after another; the filter state is carried
across calls, so block-wise output is identical to processing the whole
signal at once (this is what the real-time engine relies on).
"""
from __future__ import annotations

import numpy as np
from scipy import signal
from scipy.linalg import expm


def _foh_transfer_functions(omega: float, gamma: float, sr: float):
    """Return ((b_q, a), (b_qdot, a)) for one mode, exact under first-order hold."""
    h = 1.0 / sr
    # Augmented state [q, q̇, s, r] with s(t) = s_n + r·t/h on each step.
    M = np.zeros((4, 4))
    M[0, 1] = 1.0
    M[1, 0] = -omega * omega
    M[1, 1] = -gamma
    M[1, 2] = 1.0          # forcing enters the q̈ equation
    M[2, 3] = 1.0 / h      # ds/dt = r / h
    E = expm(M * h)
    phi = E[:2, :2]
    g_a = E[:2, 2]         # ∫ e^{A(h-τ)} B dτ
    g_b = E[:2, 3]         # ∫ e^{A(h-τ)} B (τ/h) dτ
    # x[n+1] = Φ x[n] + (g_a - g_b) s[n] + g_b s[n+1]
    # Substituting z = x - g_b s gives a standard discrete state space.
    b_d = phi @ g_b + g_a - g_b
    # Transfer functions written out for the 2×2 case instead of using ss2tf, whose
    # numerator is a difference of O(1) polynomials and loses ~6 digits when ωh ≪ 1.
    # Denominator det(zI − Φ): det Φ = e^{−γh} exactly, so for γ = 0 the poles lie
    # exactly on the unit circle and no energy drifts in or out.
    tr, det = phi[0, 0] + phi[1, 1], np.exp(-gamma * h)
    a = np.array([1.0, -tr, det])
    b0, b1 = b_d
    d_q, d_v = g_b
    b_q = np.array([d_q, b0 - d_q * tr, phi[0, 1] * b1 - phi[1, 1] * b0 + d_q * det])
    b_v = np.array([d_v, b1 - d_v * tr, phi[1, 0] * b0 - phi[0, 0] * b1 + d_v * det])
    return [(b_q, a), (b_v, a)]


def hold_compensation_fir(numtaps: int = 31, band: float = 0.4) -> np.ndarray:
    """Linear-phase FIR that undoes the first-order-hold magnitude error.

    Treating the input as linear between samples multiplies the response of
    every mode by exactly sinc²(f/sr) relative to the true band-limited
    signal (no phase error). Pre-filtering the drive with ≈ 1/sinc² up to
    `band`·sr removes it: with the defaults the residual is below 4e-6 up
    to 0.4·sr. The filter is symmetric with (numtaps−1)/2 samples of delay.
    """
    f = np.linspace(0.0, 2.0 * band, 300)          # in units of Nyquist (fs = 2)
    g = 1.0 / np.sinc(f / 2.0) ** 2
    return signal.firls(numtaps, np.column_stack([f[:-1], f[1:]]).ravel(),
                        np.column_stack([g[:-1], g[1:]]).ravel(), fs=2)


def interpolation_fir(oversample: int, half_taps: int = 64, beta: float = 12.0) -> np.ndarray:
    """Band-limited interpolation filter: flat to ±1e-6 up to 0.4·sr, −130 dB above 0.6·sr."""
    return signal.firwin(2 * half_taps * oversample + 1, 0.9 / oversample, window=("kaiser", beta))


def prepare_drive(s: np.ndarray, oversample: int = 4, compensate_hold: bool = True) -> np.ndarray:
    """Offline drive preparation: band-limited upsampling, then zero-phase hold compensation.

    Why both: with the input held linear between samples, the sampled response of a
    mode equals the true response to the band-limited signal times sinc²(f/sr), plus
    small aliased images of the response above Nyquist. Compensation removes the
    first; running the oscillators at oversample × sr pushes the images far away.
    With oversample = 4 the steady-state amplitude error is below 2e-4 for any mode
    and any drive frequency up to 0.375·sr (tests/test_modal.py).
    Sampling the result at every `oversample`-th point gives exact values at the
    original sample instants.
    """
    s = np.asarray(s, float).ravel()
    if oversample > 1:
        s = signal.resample_poly(s, oversample, 1, window=interpolation_fir(oversample))
    if compensate_hold:
        s = np.convolve(s, hold_compensation_fir(), mode="same")
    return s


class ModalBank:
    """Drive many modes with one signal.

    Parameters
    ----------
    omega : angular eigenfrequencies ω_k in rad/s.
    gamma : damping rates γ_k in 1/s (scalar or per mode).
    coupling : participation factors κ_k (per mode).
    sr : sample rate in Hz.
    compensate_hold : causal real-time mode. Pre-filters the drive with
        hold_compensation_fir(); outputs are then delayed by `latency`
        samples. Offline code should instead apply the same FIR with zero
        phase before calling process() (see simulate.py).
    """

    def __init__(self, omega, gamma, coupling, sr: float, compensate_hold: bool = False):
        omega = np.asarray(omega, float).ravel()
        gamma = np.broadcast_to(np.asarray(gamma, float), omega.shape).astype(float)
        coupling = np.broadcast_to(np.asarray(coupling, float), omega.shape).astype(float)
        if np.any(omega <= 0):
            raise ValueError("all eigenfrequencies must be positive")
        if np.any(gamma < 0):
            raise ValueError("damping rates must be non-negative")
        if np.any(omega >= np.pi * sr):
            raise ValueError("a mode lies at or above the Nyquist frequency; drop it before building the bank")
        self.omega, self.gamma, self.coupling, self.sr = omega, gamma, coupling, float(sr)
        tfs = [_foh_transfer_functions(w, g, sr) for w, g in zip(omega, gamma)]
        self._b_q = np.array([t[0][0] for t in tfs])
        self._b_v = np.array([t[1][0] for t in tfs])
        self._a = np.array([t[0][1] for t in tfs])
        self._active = np.flatnonzero(coupling != 0.0)
        self._fir = hold_compensation_fir() if compensate_hold else None
        self.latency = 0 if self._fir is None else (self._fir.size - 1) // 2
        self.reset()

    @property
    def n_modes(self) -> int:
        return self.omega.size

    def reset(self) -> None:
        k = self.n_modes
        self._z_q = np.zeros((k, 2))
        self._z_v = np.zeros((k, 2))
        self._z_fir = None if self._fir is None else np.zeros(self._fir.size - 1)

    def process(self, s: np.ndarray):
        """Advance the bank over one block of drive samples.

        Returns q, q̇ with shape (n_modes, len(s)).
        """
        s = np.asarray(s, float).ravel()
        if self._fir is not None:
            s, self._z_fir = signal.lfilter(self._fir, [1.0], s, zi=self._z_fir)
        q = np.zeros((self.n_modes, s.size))
        qd = np.zeros_like(q)
        for k in self._active:
            a = self._a[k]
            yq, self._z_q[k] = signal.lfilter(self._b_q[k], a, s, zi=self._z_q[k])
            yv, self._z_v[k] = signal.lfilter(self._b_v[k], a, s, zi=self._z_v[k])
            q[k] = self.coupling[k] * yq
            qd[k] = self.coupling[k] * yv
        return q, qd

    def acceleration(self, q: np.ndarray, qd: np.ndarray, s: np.ndarray) -> np.ndarray:
        """q̈ from the equation of motion, sample by sample."""
        s = np.asarray(s, float).ravel()
        return (self.coupling[:, None] * s[None, :]
                - self.gamma[:, None] * qd
                - (self.omega ** 2)[:, None] * q)

    def energy(self, q: np.ndarray, qd: np.ndarray) -> np.ndarray:
        """Per-mode energy ½(q̇² + ω²q²). In joules when modes are mass-normalised in SI."""
        return 0.5 * (qd ** 2 + (self.omega ** 2)[:, None] * q ** 2)


def steady_state_gain(omega0, gamma, omega):
    """|q/κs| for a sinusoidal drive at ω in steady state (analytic)."""
    omega0 = np.asarray(omega0, float)
    omega = np.asarray(omega, float)
    return 1.0 / np.sqrt((omega0 ** 2 - omega ** 2) ** 2 + (gamma * omega) ** 2)


def impulse_response(omega0: float, gamma: float, t):
    """q(t) for κ·s(t) = δ(t), underdamped case (analytic)."""
    t = np.asarray(t, float)
    wd = np.sqrt(omega0 ** 2 - gamma ** 2 / 4.0)
    return np.where(t >= 0, np.exp(-gamma * t / 2.0) * np.sin(wd * t) / wd, 0.0)
