"""The oscillator bank against closed-form solutions."""
import numpy as np
import pytest

from stoe_physics.modal import (ModalBank, hold_compensation_fir, impulse_response, prepare_drive,
                                steady_state_gain)

SR = 48000


def _steady_amp(w0, gamma, w, oversample, compensate):
    bank = ModalBank([w0], gamma, [1.0], SR * oversample)
    t = np.arange(int(SR * max(60 / gamma, 0.3))) / SR           # many decay times: transient gone
    q, _ = bank.process(prepare_drive(np.sin(w * t), oversample, compensate))
    q = q[0, ::oversample]
    n_tail = max(4000, int(SR * 20 / (w / (2 * np.pi))))
    sl = slice(-n_tail - 300, -300)                               # stay clear of the filter edges
    tt, tail = t[sl], q[sl]
    basis = np.stack([np.sin(w * tt), np.cos(w * tt)], axis=1)     # least-squares amplitude at ω
    return np.hypot(*np.linalg.lstsq(basis, tail, rcond=None)[0])


@pytest.mark.parametrize("f0", [30.0, 440.0, 6000.0])
def test_steady_state_matches_analytic(f0):
    w0, gamma = 2 * np.pi * f0, 2 * np.pi * f0 / 25.0
    for f in (0.5 * f0, 0.97 * f0, f0, 1.6 * f0, 18000.0):      # 18 kHz = 0.375·sr
        w = 2 * np.pi * f
        assert _steady_amp(w0, gamma, w, 4, True) == pytest.approx(steady_state_gain(w0, gamma, w), rel=3e-4)


def test_uncompensated_hold_error_is_sinc_squared():
    """Why prepare_drive exists: holding the input linear between samples costs sinc²(f/sr) at resonance."""
    for f in (3000.0, 9600.0):
        w = 2 * np.pi * f
        ratio = _steady_amp(w, w / 25, w, 1, False) / steady_state_gain(w, w / 25, w)
        assert ratio == pytest.approx(np.sinc(f / SR) ** 2, rel=1e-4)


def test_causal_compensation_equals_offline_shifted():
    rng = np.random.default_rng(4)
    s = np.pad(rng.standard_normal(6000), 64)   # silence at both ends, so 'same' loses nothing
    w = 2 * np.pi * np.array([200.0, 3000.0])
    rt = ModalBank(w, w / 30, [1.0, 1.0], SR, compensate_hold=True)
    q_rt, _ = rt.process(np.concatenate([s, np.zeros(rt.latency)]))
    off = ModalBank(w, w / 30, [1.0, 1.0], SR)
    q_off, _ = off.process(np.convolve(s, hold_compensation_fir(), mode="same"))
    np.testing.assert_allclose(q_rt[:, rt.latency:], q_off, atol=1e-12 * np.abs(q_off).max())


def test_impulse_response_matches_analytic():
    w0, gamma = 2 * np.pi * 220.0, 30.0
    bank = ModalBank([w0], gamma, [1.0], SR)
    # A unit-area triangle of half-width 1/SR is what first-order hold sees for a discrete delta of height SR.
    s = np.zeros(SR // 4)
    s[0] = SR
    q, _ = bank.process(s)
    t = np.arange(s.size) / SR
    ref = impulse_response(w0, gamma, t)
    # The FOH triangle spans [0, h]; compare after it has ended, with the exact convolution offset of one sample's half-width.
    err = np.max(np.abs(q[0, 10:] - ref[10:])) / np.max(np.abs(ref))
    assert err < 5e-4


def test_undamped_energy_is_conserved():
    w0 = 2 * np.pi * 330.0
    bank = ModalBank([w0], 0.0, [1.0], SR)
    s = np.zeros(SR * 5)
    s[:200] = np.hanning(200)
    q, qd = bank.process(s)
    e = bank.energy(q, qd)[0, 400:]
    assert np.ptp(e) / e.mean() < 1e-9


def test_block_processing_equals_whole_signal():
    rng = np.random.default_rng(1)
    w = 2 * np.pi * np.array([55.0, 261.6, 1500.0, 9000.0])
    s = rng.standard_normal(SR // 2)
    whole = ModalBank(w, w / 40, [1.0, -0.5, 2.0, 0.3], SR)
    q_w, qd_w = whole.process(s)
    blocks = ModalBank(w, w / 40, [1.0, -0.5, 2.0, 0.3], SR)
    parts = [blocks.process(s[i:i + 777]) for i in range(0, s.size, 777)]
    q_b = np.concatenate([p[0] for p in parts], axis=1)
    qd_b = np.concatenate([p[1] for p in parts], axis=1)
    np.testing.assert_allclose(q_b, q_w, rtol=0, atol=1e-12 * np.abs(q_w).max())
    np.testing.assert_allclose(qd_b, qd_w, rtol=0, atol=1e-12 * np.abs(qd_w).max())


def test_equation_of_motion_holds_in_discrete_time():
    """q̈ reconstructed from the EOM must agree with differentiating q̇ numerically."""
    w0, gamma = 2 * np.pi * 150.0, 12.0
    bank = ModalBank([w0], gamma, [1.0], SR)
    t = np.arange(SR // 5) / SR
    s = np.sin(2 * np.pi * 97 * t) + 0.3 * np.sin(2 * np.pi * 410 * t)
    q, qd = bank.process(s)
    qdd = bank.acceleration(q, qd, s)[0]
    num = np.gradient(qd[0], 1 / SR)
    assert np.max(np.abs(num[5:-5] - qdd[5:-5])) / np.max(np.abs(qdd)) < 1e-3


def test_modes_above_nyquist_are_rejected():
    with pytest.raises(ValueError):
        ModalBank([2 * np.pi * 30000.0], 1.0, [1.0], SR)
