"""Validation and demonstration figures for the physics core.

Run:  python examples/make_figures.py      (writes figures/*.png and runs/demo_membrane/)
"""
from __future__ import annotations

import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

from stoe_physics import AirColumn, CircularMembrane, RunConfig, StringHarp, simulate, write_datapack
from stoe_physics.modal import ModalBank, prepare_drive, steady_state_gain
from stoe_physics.signals import harmonic_tone, midi_to_hz, tones

SR = 48000
ROOT = Path(__file__).resolve().parents[1]
FIG = ROOT / "figures"
FIG.mkdir(exist_ok=True)
plt.rcParams.update({"figure.dpi": 130, "font.size": 9, "axes.spines.top": False, "axes.spines.right": False})
INK, BLUE, OCHRE = "#15181B", "#2C5C7E", "#9A5B2C"


def fig_modes():
    mem = CircularMembrane.tuned(100.0, 0.15, 0.26, m_max=4, n_max=3)
    seen, idx = set(), []
    for i, l in enumerate(mem.labels):
        if l["orient"] == "c" and (l["m"], l["n"]) not in seen:
            seen.add((l["m"], l["n"])); idx.append(i)
    idx = idx[:10]
    X, Y = mem.grid(241)
    phi = mem.shape(X.ravel(), Y.ravel())
    fig, axes = plt.subplots(2, 5, figsize=(10, 4.4))
    for ax, i in zip(axes.ravel(), idx):
        z = phi[i].reshape(X.shape)
        z = np.ma.masked_where(np.hypot(X, Y) > mem.R, z)
        lim = np.abs(z).max()
        ax.imshow(z, cmap="RdBu_r", vmin=-lim, vmax=lim, origin="lower")
        ax.contour(z, levels=[0], colors=INK, linewidths=1.2, origin="lower")
        l = mem.labels[i]
        ax.set_title(f"(m,n)=({l['m']},{l['n']})   f/f01={l['ratio_to_f01']:.3f}")
        ax.axis("off")
    fig.suptitle("Circular membrane eigenmodes; black lines are nodal lines (computed, not drawn)")
    fig.tight_layout()
    fig.savefig(FIG / "01_membrane_modes.png")
    plt.close(fig)


def fig_accuracy():
    w0, g = 2 * np.pi * 1000.0, 2 * np.pi * 1000.0 / 25
    freqs = np.geomspace(50, 18000, 40)
    fig, ax = plt.subplots(1, 2, figsize=(10, 3.6))
    for os_, comp, lab, col in ((1, False, "hold only, 1×", OCHRE), (1, True, "compensated, 1×", BLUE), (4, True, "compensated, 4× (default)", INK)):
        errs, amps = [], []
        for f in freqs:
            w = 2 * np.pi * f
            bank = ModalBank([w0], g, [1.0], SR * os_)
            t = np.arange(int(SR * 0.4)) / SR
            q, _ = bank.process(prepare_drive(np.sin(w * t), os_, comp))
            q = q[0, ::os_]
            sl = slice(-4300, -300)
            B = np.stack([np.sin(w * t[sl]), np.cos(w * t[sl])], 1)
            a = np.hypot(*np.linalg.lstsq(B, q[sl], rcond=None)[0])
            amps.append(a); errs.append(abs(a / steady_state_gain(w0, g, w) - 1))
        ax[1].loglog(freqs, errs, "o-", ms=3, color=col, label=lab)
        if os_ == 4:
            ax[0].loglog(freqs, amps, "o", ms=3, color=col, label="simulated")
    ff = np.geomspace(50, 18000, 400)
    ax[0].loglog(ff, steady_state_gain(w0, g, 2 * np.pi * ff), color=BLUE, lw=1, label="analytic")
    ax[0].set(xlabel="drive frequency (Hz)", ylabel="|q| per unit drive", title="Mode at 1 kHz, Q = 25")
    ax[1].set(xlabel="drive frequency (Hz)", ylabel="relative amplitude error", title="Discretisation error")
    ax[0].legend(frameon=False); ax[1].legend(frameon=False)
    fig.tight_layout()
    fig.savefig(FIG / "02_accuracy.png")
    plt.close(fig)


def fig_laser():
    mem = CircularMembrane.tuned(150.0, 0.10, 0.20, m_max=6, n_max=4, Q=40)
    base = 220.0
    intervals = [("octave 2:1", 2.0), ("fifth 3:2", 1.5), ("major third 5:4", 1.25),
                 ("tritone 45:32", 45 / 32), ("1:1.02 (beats: swells along a line)", 1.02)]
    fig, axes = plt.subplots(1, len(intervals), figsize=(12, 2.9))
    for ax, (name, r) in zip(axes, intervals):
        s = tones([base, base * r], duration=1.2, sr=SR)
        res = simulate(mem, s, SR, RunConfig(drive_gain=2.0, observables=["displacement_ms"],
                                             laser={"mirror": [0.035, 0.02], "screen_distance": 1.0}))
        spot = res.laser["spot"][int(0.8 * SR):int(1.1 * SR)] * 1000
        ax.plot(spot[:, 0], spot[:, 1], color=BLUE, lw=0.4)
        ax.set_aspect("equal"); ax.set_title(name); ax.set_xticks([]); ax.set_yticks([])
    fig.suptitle("Laser-spot traces from two simultaneous notes (A3 + interval). Simple ratios close; near-unisons beat.")
    fig.tight_layout()
    fig.savefig(FIG / "03_laser_intervals.png")
    plt.close(fig)


def fig_sand():
    mem = CircularMembrane.tuned(100.0, 0.15, 0.26, m_max=5, n_max=3, Q=60)
    picks = [(1, 1), (2, 1), (0, 2), (3, 1), (1, 2)]
    fig, axes = plt.subplots(1, len(picks), figsize=(12, 2.8))
    for ax, (m, n) in zip(axes, picks):
        i = next(i for i, l in enumerate(mem.labels) if (l["m"], l["n"], l["orient"]) == (m, n, "c"))
        s = tones([mem.freqs[i]], duration=2.5, sr=SR, fade_s=0.05)
        res = simulate(mem, s, SR, RunConfig(drive_gain=150.0, seed=1, observables=["velocity_ms", "acceleration_ms"],
                                             sand={"n": 6000, "record": 10}))
        p = res.sand["final_all"]
        ax.scatter(p[:, 0], p[:, 1], s=0.6, color=INK, lw=0)
        ax.add_patch(plt.Circle((0, 0), mem.R, fill=False, color=BLUE, lw=0.8))
        ax.set_aspect("equal"); ax.axis("off")
        ax.set_title(f"{mem.freqs[i]:.0f} Hz  → ({m},{n})")
    fig.suptitle("Chladni sand after 2.5 s of a pure tone at each eigenfrequency (drive off-centre, so neighbours also move)")
    fig.tight_layout()
    fig.savefig(FIG / "04_sand.png")
    plt.close(fig)


def fig_kundt():
    fig, axes = plt.subplots(2, 1, figsize=(10, 4.2), sharex=True)
    for ax, ends, odd in ((axes[0], "open-open", False), (axes[1], "closed-open", True)):
        tube = AirColumn(0.60, ends=ends, n_modes=20, Q=40)
        f1 = tube.freqs[0]
        s = harmonic_tone(f1, duration=1.0, sr=SR, rolloff=1.0)
        res = simulate(tube, s, SR, RunConfig(drive_gain=1e-3))
        x = res.observables["particle_velocity_ms"].coords[:, 0]
        v = res.fields["particle_velocity_ms"][-10:].mean(axis=0)
        p = res.fields["pressure_ms"][-10:].mean(axis=0)
        ax.fill_between(x, 0, v / v.max(), color=BLUE, alpha=0.35, label="particle velocity² (powder is swept from here)")
        ax.plot(x, p / p.max(), color=OCHRE, lw=1, label="pressure²")
        rat = tube.freqs / f1
        ax.set_title(f"{ends} tube 0.60 m, driven by a harmonic tone at its f1 = {f1:.0f} Hz;  mode ratios {np.round(rat[:5]).astype(int).tolist()}…")
        ax.set_yticks([])
        ax.legend(frameon=False, loc="upper right", fontsize=7)
    axes[1].set_xlabel("position along tube (m)")
    fig.tight_layout()
    fig.savefig(FIG / "05_air_columns.png")
    plt.close(fig)


def fig_harp():
    harp = StringHarp.chromatic(48, 84, n_harmonics=12, Q=400)
    names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
    midi = np.arange(48, 85)
    chords = [("C major triad (C4 E4 G4)", [60, 64, 67]), ("tritone cluster (C4 F#4)", [60, 66])]
    fig, axes = plt.subplots(2, 1, figsize=(11, 4.6), sharex=True)
    for ax, (name, notes) in zip(axes, chords):
        parts, amps = [], []
        for m in notes:
            f0 = midi_to_hz(m)
            for n in range(1, 9):
                if n * f0 < 0.4 * SR:
                    parts.append(n * f0); amps.append(1.0 / n)
        s = tones(parts, amps, duration=1.5, sr=SR)
        res = simulate(harp, s, SR, RunConfig(observables=["displacement_ms"]))
        e = harp.resonance_index(res.mode_energy[-20:].mean(axis=0))
        cols = [OCHRE if m in notes else BLUE for m in midi]
        ax.bar(midi, e / e.max(), color=cols, width=0.8)
        ax.set_title(name + "  (ochre: notes played; blue: strings that ring in sympathy; per-string resonance index)")
        ax.set_yticks([])
    axes[1].set_xticks(midi[::2], [f"{names[m % 12]}{m // 12 - 1}" for m in midi[::2]], fontsize=7)
    fig.tight_layout()
    fig.savefig(FIG / "06_sympathetic_harp.png")
    plt.close(fig)


def fig_plate():
    from stoe_physics.plate import KirchhoffPlate
    p = KirchhoffPlate(0.24, 0.24, 0.0008, degree=16, n_modes=40, Q=150)
    driven = [i for i in np.argsort(-np.abs(p.coupling)) if abs(p.coupling[i]) > 0.02 * np.abs(p.coupling).max()]
    picks = sorted(driven[:5])
    fig, axes = plt.subplots(2, len(picks), figsize=(12, 5))
    X, Y = p.grid(201)
    phi = p.shape(X.ravel(), Y.ravel())
    for col, i in enumerate(picks):
        z = phi[i].reshape(X.shape)
        lim = np.abs(z).max()
        ax = axes[0, col]
        ax.imshow(z, cmap="RdBu_r", vmin=-lim, vmax=lim, origin="lower", extent=[-.12, .12, -.12, .12])
        ax.contour(X, Y, z, levels=[0], colors=INK, linewidths=1.0)
        ax.set_title(f"mode at {p.freqs[i]:.0f} Hz"); ax.axis("off")
        # drive level chosen so the fastest antinode reaches 1 m/s at resonance:
        # peak velocity = κ·A·Q·max|φ| / ω  →  A = v ω / (κ Q max|φ|)
        Q = p.omega[i] / p.gamma[i]
        A = 1.0 * p.omega[i] / (abs(p.coupling[i]) * Q * np.abs(phi[i]).max())
        s = tones([p.freqs[i]], duration=3.0, sr=SR, fade_s=0.05)
        res = simulate(p, s, SR, RunConfig(drive_gain=A, seed=1, sand={"n": 8000, "record": 10}))
        pos = res.sand["final_all"]; pos = pos[~np.isnan(pos[:, 0])]
        ax = axes[1, col]
        ax.add_patch(plt.Rectangle((-.12, -.12), .24, .24, fill=False, color=BLUE, lw=0.8))
        ax.scatter(pos[:, 0], pos[:, 1], s=0.6, color=INK, lw=0)
        ax.set_xlim(-.125, .125); ax.set_ylim(-.125, .125); ax.set_aspect("equal"); ax.axis("off")
        note = "  (no inner nodal line)" if col == 0 else ""
        ax.set_title(f"{pos.shape[0]} of 8000 grains stay{note}", fontsize=8)
    fig.suptitle("Chladni plate 24 × 24 cm, 0.8 mm aluminium, bolted at the centre and shaken (Ritz method); sand after 3 s")
    fig.tight_layout()
    fig.savefig(FIG / "07_chladni_plate.png")
    plt.close(fig)


def fig_bar():
    from stoe_physics.bar import FreeBar
    uni = FreeBar(0.4, 0.05, 0.022, n_modes=3)
    mar = FreeBar.tuned(261.63)
    fig, axes = plt.subplots(2, 2, figsize=(11, 4.6), gridspec_kw={"width_ratios": [1, 1.3]})
    for row, (bar, name) in enumerate(((uni, "uniform bar"), (mar, "marimba bar, arch tuned"))):
        u = np.linspace(0, 1, 400)
        h = bar.thickness_fn(u)
        ax = axes[row, 0]
        ax.fill_between(u * bar.L * 100, 0, h * 1000, color=OCHRE, alpha=0.6)
        ax.set(ylabel="thickness (mm)", ylim=(0, 26), title=f"{name}: f = {np.round(bar.freqs[:3]).astype(int).tolist()} Hz")
        ax = axes[row, 1]
        x = np.linspace(0, bar.L, 400)
        sh = bar.shape(x)
        for k in range(3):
            ax.plot(x * 100, sh[k] / np.abs(sh[k]).max() - 2.2 * k, color=[INK, BLUE, OCHRE][k], lw=1.2)
            ax.text(bar.L * 100 * 1.01, -2.2 * k, f"{bar.freqs[k] / bar.freqs[0]:.3f}", va="center", fontsize=8)
        ax.axhline(0, color="#bbb", lw=0.5)
        ax.set_yticks([]); ax.set_title("first three mode shapes and frequency ratios")
    axes[1, 0].set_xlabel("position (cm)"); axes[1, 1].set_xlabel("position (cm)")
    fig.tight_layout()
    fig.savefig(FIG / "08_marimba_bar.png")
    plt.close(fig)


def fig_faraday():
    from stoe_physics.faraday import FaradayTank
    tank = FaradayTank(radius=0.04, f_max=40)
    fig, axes = plt.subplots(1, 3, figsize=(11, 4.4))
    for ax, f_drive in zip(axes, (36.0, 48.0, 60.0)):
        i = int(np.argmin(np.abs(tank.freqs - f_drive / 2)))
        A = 2.5 * tank.threshold_amplitude(i)
        s = tones([f_drive], duration=5.0, sr=SR, fade_s=0.2)
        res = simulate(tank, s, SR, RunConfig(drive_gain=A, grid_n=161, seed=4, observables=["elevation_ms"],
                                              snapshots=["elevation_ms"]))
        z = res.snapshots["elevation_ms"][-15].reshape(161, 161) * 1e6
        X, Y = tank.grid(161)
        z = np.ma.masked_where(np.hypot(X, Y) > tank.R, z)
        lim = np.abs(z).max()
        ax.imshow(z, cmap="RdBu_r", vmin=-lim, vmax=lim, origin="lower")
        ax.set_title(f"drive {f_drive:.0f} Hz at {A:.2f} m/s²  →  waves at {f_drive / 2:.0f} Hz,\n"
                     f"λ ≈ {tank.labels[i]['wavelength_m'] * 1000:.1f} mm")
        ax.axis("off")
    fig.suptitle("Faraday waves in an 8 cm dish of water (4 mm deep): surface snapshot after 5 s, 2.5 × onset threshold")
    fig.tight_layout(rect=(0, 0, 1, 0.93))
    fig.savefig(FIG / "09_faraday.png")
    plt.close(fig)


def fig_timpani():
    from stoe_physics.timpani import Timpani
    from scipy.special import jn_zeros
    tp = Timpani()
    r = {(l["m"], l["n"]): l for l in tp.labels if l["orient"] == "c"}
    seq = [(1, 1), (2, 1), (3, 1), (4, 1), (5, 1)]
    ideal = [jn_zeros(m, n)[-1] / jn_zeros(1, 1)[0] for m, n in seq]
    model = [r[mn]["ratio_to_f11"] for mn in seq]
    measured = [1.0, 1.50, 1.97, 2.44, None]
    fig, axes = plt.subplots(1, 2, figsize=(11, 3.8), gridspec_kw={"width_ratios": [1.2, 1]})
    ax = axes[0]; x = np.arange(len(seq))
    ax.bar(x - 0.27, ideal, 0.27, color="#b9c2c8", label="ideal membrane (no air)")
    ax.bar(x, model, 0.27, color=BLUE, label="model: air loading + kettle")
    ax.bar(x[:4] + 0.27, measured[:4], 0.27, color=OCHRE, label="measured kettledrum (Fletcher & Rossing)")
    for i, v in enumerate([1, 1.5, 2, 2.5, 3]):
        ax.axhline(v, color="#ddd", lw=0.6, zorder=0)
    ax.set_xticks(x, [f"({m},{n})" for m, n in seq]); ax.set_ylabel("frequency / f(1,1)")
    ax.set_title("Air pulls the overtones onto 1 : 1.5 : 2 : 2.5 (a harmonic series)"); ax.legend(frameon=False, fontsize=7)
    ax = axes[1]
    names = [f"({l['m']},{l['n']})" for l in tp.labels if l["orient"] == "c"][:8]
    qs = [l["Q"] for l in tp.labels if l["orient"] == "c"][:8]
    fs = [l["f_hz"] for l in tp.labels if l["orient"] == "c"][:8]
    ax.bar(range(len(qs)), qs, color=[OCHRE if n.startswith("(0") else BLUE for n in names])
    ax.set_xticks(range(len(qs)), [f"{n}\n{f:.0f} Hz" for n, f in zip(names, fs)], fontsize=7)
    ax.set_ylabel("Q (radiation + internal)"); ax.set_title("Axisymmetric modes (ochre) radiate like a piston and die fast")
    fig.tight_layout(); fig.savefig(FIG / "10_timpani.png"); plt.close(fig)


def fig_cymbal():
    from scipy.signal import spectrogram
    from stoe_physics.cymbal import VonKarmanDisk, VonKarmanBank
    p = VonKarmanDisk.crash(n_modes=24, Q=600)
    sr = 48000; dur = 1.6
    pulse = np.zeros(int(sr * dur)); n = int(0.002 * sr); pulse[:n] = np.sin(np.pi * np.arange(n) / n)   # 2 ms stick strike
    fig, axes = plt.subplots(1, 3, figsize=(12, 3.8))
    for ax, (gain, title) in zip(axes[:2], ((2.0, "soft strike (linear)"), (300.0, "hard strike (nonlinear)"))):
        bank = VonKarmanBank(p, np.arange(p.n_modes), sr)
        q, v = bank.process(gain * pulse)
        w = p.coupling @ v / np.abs(p.coupling).max()
        f, t, S = spectrogram(w, sr, nperseg=4096, noverlap=3584)
        sel = f < 650
        S = 10 * np.log10(S[sel] / S[sel].max() + 1e-12)
        ax.pcolormesh(t, f[sel], S, vmin=-60, vmax=0, cmap="magma", shading="auto")
        ax.set(title=title, xlabel="time (s)"); ax.set_ylabel("Hz")
        for fm in p.freqs: ax.axhline(fm, color="w", lw=0.3, alpha=0.25)
        E = 0.5 * (v ** 2 + (p.omega ** 2)[:, None] * q ** 2)
        hi = E[p.freqs > 2 * p.freqs[0]].sum(0) / E.sum(0)
        axes[2].plot(np.arange(len(hi))[::200] / sr, hi[::200], label=title, color=BLUE if gain < 100 else OCHRE)
    axes[2].set(title="share of energy in modes above 2·f₁", xlabel="time (s)", ylim=(0, 1)); axes[2].legend(frameon=False, fontsize=7)
    fig.suptitle("16-inch crash as a shallow bronze shell (dome, bell, 1.1→0.7 mm), struck near the rim; 24 modes, white lines = linear modes")
    fig.tight_layout(); fig.savefig(FIG / "11_cymbal_cascade.png"); plt.close(fig)


def demo_datapack():
    mem = CircularMembrane.tuned(110.0, 0.15, 0.26, m_max=6, n_max=4, Q=40)
    t = np.arange(int(SR * 2.0)) / SR
    s = tones([110.0, 165.0], duration=1.0, sr=SR)
    s = np.concatenate([s, tones([110.0 * 2 ** (7 / 12), 220.0], duration=1.0, sr=SR)])
    cfg = RunConfig(drive_gain=60.0, seed=0, laser={"mirror": [0.05, 0.02], "screen_distance": 1.0},
                    sand={"n": 4000, "record": 1000})
    res = simulate(mem, s, SR, cfg)
    out = write_datapack(ROOT / "runs" / "demo_membrane", mem, s, SR, cfg, res, source_name="synth: A2+E3, then E3+A3")
    return out


if __name__ == "__main__":
    import sys
    only = set(sys.argv[1:])
    for f in (fig_modes, fig_accuracy, fig_laser, fig_sand, fig_kundt, fig_harp, fig_plate, fig_bar, fig_faraday, fig_timpani, fig_cymbal):
        if only and f.__name__ not in only:
            continue
        f()
        print("done", f.__name__)
    print("datapack:", demo_datapack())
