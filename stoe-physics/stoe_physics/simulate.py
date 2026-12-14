"""Run a body under a drive signal and write the run's data package.

The run is processed in blocks with the filter state carried across blocks,
exactly as the real-time engine will. For every video frame it records:

- per-mode energy ½(q̇² + ω²q²);
- every observable field's mean square over the frame, computed exactly
  from the frame's modal covariance (cross terms between modes included);
- for membranes, optionally the laser-spot trajectory at audio rate and the
  positions of Chladni sand grains.

Everything needed to reproduce the run (parameters, seeds, input hash,
library versions) goes to meta.json; arrays go to run.h5.
"""
from __future__ import annotations

import hashlib
import json
import platform
import sys
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from . import __version__
from scipy import signal

from .bodies import Body
from .modal import ModalBank, prepare_drive
from .optics import laser_spot
from .particles import SandSimulator


@dataclass
class RunConfig:
    frame_rate: int = 60
    block_frames: int = 30
    drive_gain: float = 1.0          # converts the input signal to drive units (Pa, N, m/s², …)
    seed: int = 0
    grid_n: int = 81                 # 2-D field grid (grid_n × grid_n)
    nyquist_margin: float = 0.8      # drop modes above this fraction of Nyquist (0.8 → 0.4·sr)
    compensate_hold: bool = True     # undo the first-order-hold sinc² error (zero phase, offline)
    oversample: int = 4              # run the oscillators at oversample × sr (see modal.prepare_drive)
    prune_tol: float = 1e-6          # per frame, skip modes whose contribution is below this fraction of the largest
    base_highpass_hz: float = 2.0    # leaky integration of support acceleration into support velocity
    laser: dict | None = None        # {"mirror": [x, y], "screen_distance": 1.0}
    sand: dict | None = None         # {"n": 4000, "record": 1000, "g": 9.81}
    observables: list | None = None  # names to compute; None = all
    snapshots: list | None = None    # observables to also store instantaneously at each frame's last sample


@dataclass
class RunResult:
    sr: int
    n_samples: int
    frame_rate: int
    frame_times: np.ndarray
    kept_modes: np.ndarray
    mode_energy: np.ndarray                      # (F, K)
    fields: dict = field(default_factory=dict)   # name -> (F, P) mean square over each frame
    observables: dict = field(default_factory=dict)  # name -> Observable
    snapshots: dict = field(default_factory=dict)    # name -> (F, P) instantaneous value
    laser: dict | None = None
    sand: dict | None = None


def _make_engine(body: Body, keep, sr_sim: int, seed: int):
    if hasattr(body, "make_engine"):
        return body.make_engine(keep, sr_sim, seed)
    return ModalBank(body.omega[keep], body.gamma[keep], body.coupling[keep], sr_sim)


def simulate(body: Body, s: np.ndarray, sr: int, cfg: RunConfig | None = None) -> RunResult:
    cfg = cfg or RunConfig()
    s = np.asarray(s, float).ravel() * cfg.drive_gain
    if sr % cfg.frame_rate:
        raise ValueError(f"sample rate {sr} must be a multiple of the frame rate {cfg.frame_rate}")
    hop = sr // cfg.frame_rate
    n_frames = int(np.ceil(s.size / hop))
    s_pad = np.zeros(n_frames * hop)
    s_pad[: s.size] = s
    os_ = max(1, int(cfg.oversample)) if getattr(body, "supports_oversample", True) else 1
    s_sim = prepare_drive(s_pad, os_, cfg.compensate_hold)   # length n_frames · hop · os_

    keep = np.flatnonzero((body.omega < cfg.nyquist_margin * np.pi * sr) & (body.coupling != 0.0))
    bank = _make_engine(body, keep, sr * os_, cfg.seed)

    obs_all = {o.name: o for o in body.observables(grid_n=cfg.grid_n)}
    names = list(cfg.observables or obs_all)
    for n in cfg.snapshots or []:
        if n not in names:
            names.append(n)
    sand = None
    if cfg.sand is not None:
        if not hasattr(body, "sand_domain"):
            raise ValueError(f"sand is not defined for a {body.kind}")
        names += [n for n in ("velocity_ms", "acceleration_ms") if n not in names]
        sand = SandSimulator(int(cfg.sand.get("n", 4000)), body.sand_domain(), seed=cfg.seed,
                             g=float(cfg.sand.get("g", 9.81)))
        n_rec = int(cfg.sand.get("record", 1000))
        sand_frames = []
    obs = {n: obs_all[n] for n in names}
    bases = {n: o.basis[keep] for n, o in obs.items()}
    bmax = {n: np.abs(b).max(axis=1) for n, b in bases.items()}

    laser_geo = None
    if cfg.laser is not None:
        if not hasattr(body, "grad"):
            raise ValueError(f"the laser lever needs a 2-D surface; a {body.kind} has none")
        mx, my = cfg.laser["mirror"]
        laser_geo = {"G": body.grad([mx], [my])[keep, :, 0],      # (K, 2)
                     "phi": body.shape([mx], [my])[keep, 0],       # (K,)
                     "L": float(cfg.laser.get("screen_distance", 1.0))}
        spots, slopes, u_mirror = [], [], []

    # support velocity for base-excited bodies: leaky (high-passed) integral of the support acceleration
    need_base_vel = any(o.drive_term == "vel" for o in obs.values())
    if need_base_vel:
        h = 1.0 / sr
        r = np.exp(-2 * np.pi * cfg.base_highpass_hz * h)
        bv_b, bv_a, bv_z = np.array([h / 2, h / 2]), np.array([1.0, -r]), np.zeros(1)

    energy = np.zeros((n_frames, body.n_modes))
    fields = {n: np.zeros((n_frames, o.basis.shape[1])) for n, o in obs.items()}
    snaps = {n: np.zeros((n_frames, obs[n].basis.shape[1])) for n in (cfg.snapshots or [])}
    block = cfg.block_frames * hop * os_
    K = len(keep)

    for start in range(0, s_sim.size, block):
        sb_sim = s_sim[start:start + block]
        q, qd = bank.process(sb_sim)
        # exact values at the original sample instants
        q, qd, sb = q[:, ::os_], qd[:, ::os_], sb_sim[::os_]
        f0 = start // (hop * os_)
        nf = sb.size // hop
        states = {"q": q, "qdot": qd}
        if any(o.state == "qddot" for o in obs.values()):
            states["qddot"] = bank.acceleration(q, qd, sb)
        drive_terms = {"accel": sb}
        if need_base_vel:
            vb, bv_z = signal.lfilter(bv_b, bv_a, sb, zi=bv_z)
            drive_terms["vel"] = vb

        e = bank.energy(q, qd).reshape(K, nf, hop).mean(axis=2)
        energy[f0:f0 + nf][:, keep] = e.T

        framed = {k: v.reshape(K, nf, hop) for k, v in states.items()}
        framed_drive = {k: v.reshape(nf, hop) for k, v in drive_terms.items()}
        for i in range(nf):
            for name, o in obs.items():
                X = framed[o.state][:, i, :]
                rms = np.sqrt(np.mean(X * X, axis=1)) * bmax[name]
                act = np.flatnonzero(rms >= cfg.prune_tol * rms.max()) if rms.max() > 0 else np.array([], int)
                Xa, Ba = X[act], bases[name][act]
                if o.drive_term is not None:
                    Xa = np.vstack([Xa, framed_drive[o.drive_term][i][None, :]])
                    Ba = np.vstack([Ba, np.ones((1, Ba.shape[1]))])
                C = Xa @ Xa.T / hop
                fields[name][f0 + i] = np.einsum("kp,kp->p", Ba, C @ Ba)
                if name in snaps:
                    snaps[name][f0 + i] = Xa[:, -1] @ Ba
            if sand is not None:
                n_grid = obs["velocity_ms"].grid_shape
                sand.step(fields["velocity_ms"][f0 + i].reshape(n_grid),
                          fields["acceleration_ms"][f0 + i].reshape(n_grid), 1.0 / cfg.frame_rate)
                sand_frames.append(sand.pos[:n_rec].astype(np.float32).copy())

        if laser_geo is not None:
            slope = (laser_geo["G"].T @ q).T          # (N, 2)
            u0 = laser_geo["phi"] @ q                 # (N,)
            slopes.append(slope)
            u_mirror.append(u0)
            spots.append(laser_spot(slope, laser_geo["L"], u0))

    res = RunResult(sr=sr, n_samples=int(s.size), frame_rate=cfg.frame_rate,
                    frame_times=(np.arange(n_frames) + 0.5) * hop / sr,
                    kept_modes=keep, mode_energy=energy, fields=fields, observables=obs, snapshots=snaps)
    if laser_geo is not None:
        res.laser = {"spot": np.concatenate(spots)[: s.size], "slope": np.concatenate(slopes)[: s.size],
                     "u_mirror": np.concatenate(u_mirror)[: s.size],
                     "mirror": list(map(float, cfg.laser["mirror"])), "screen_distance": laser_geo["L"]}
    if sand is not None:
        res.sand = {"positions": np.stack(sand_frames), "final_all": sand.pos.copy()}
    return res


# --------------------------------------------------------------------------
# Data package
# --------------------------------------------------------------------------
def _json_default(o):
    if isinstance(o, np.generic):
        return o.item()
    if isinstance(o, np.ndarray):
        return o.tolist()
    raise TypeError(type(o))


def write_datapack(out_dir: str | Path, body: Body, signal: np.ndarray, sr: int, cfg: RunConfig,
                   res: RunResult, source_name: str = "") -> Path:
    import h5py
    import scipy

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    sig32 = np.asarray(signal, np.float32)
    meta = {
        "schema": "stoe-run/1",
        "created_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {"name": source_name, "sha256": hashlib.sha256(sig32.tobytes()).hexdigest(),
                   "sample_rate": sr, "n_samples": int(sig32.size)},
        "body": body.meta(),
        "config": asdict(cfg),
        "software": {"stoe_physics": __version__, "numpy": np.__version__, "scipy": scipy.__version__,
                     "python": sys.version.split()[0], "platform": platform.platform()},
        "units": {"mode_energy": "J (SI bodies)", **{n: o.unit for n, o in res.observables.items()},
                  "laser_spot": "m", "sand_positions": "m"},
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False, default=_json_default))
    kw = {"compression": "gzip", "compression_opts": 4, "shuffle": True}
    with h5py.File(out / "run.h5", "w") as h:
        h.attrs["schema"] = "stoe-run/1"
        g = h.create_group("input")
        g.create_dataset("signal", data=sig32, **kw)
        g.attrs["sample_rate"] = sr
        g = h.create_group("modes")
        g.create_dataset("omega", data=body.omega)
        g.create_dataset("gamma", data=body.gamma)
        g.create_dataset("coupling", data=body.coupling)
        g.create_dataset("kept", data=res.kept_modes)
        g.attrs["labels_json"] = json.dumps(body.labels, default=_json_default)
        g = h.create_group("frames")
        g.create_dataset("time", data=res.frame_times)
        g.create_dataset("mode_energy", data=res.mode_energy.astype(np.float32), **kw)
        g = h.create_group("fields")
        for name, arr in res.fields.items():
            o = res.observables[name]
            d = g.create_dataset(name, data=arr.astype(np.float32), **kw)
            d.attrs["unit"] = o.unit
            d.attrs["state"] = o.state
            if o.grid_shape is not None:
                d.attrs["grid_shape"] = list(o.grid_shape)
        if res.fields:
            g.create_dataset("coords", data=next(iter(res.observables.values())).coords)
        if res.snapshots:
            g = h.create_group("snapshots")
            for name, arr in res.snapshots.items():
                g.create_dataset(name, data=arr.astype(np.float32), **kw)
        if res.laser is not None:
            g = h.create_group("laser")
            for k in ("spot", "slope", "u_mirror"):
                g.create_dataset(k, data=res.laser[k].astype(np.float32), **kw)
            g.attrs["mirror"] = res.laser["mirror"]
            g.attrs["screen_distance"] = res.laser["screen_distance"]
        if res.sand is not None:
            g = h.create_group("sand")
            g.create_dataset("positions", data=res.sand["positions"], **kw)
            g.create_dataset("final_all", data=res.sand["final_all"].astype(np.float32), **kw)
    return out
