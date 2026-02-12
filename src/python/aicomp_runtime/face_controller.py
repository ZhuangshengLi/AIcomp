"""
AIComp - Live2D face smooth + random controller (Python)

Goal
  - Consume low-frequency target outputs (e.g. from an LLM/agent) from a JSON file
  - Produce high-frequency, continuous, physically-constrained parameters (e.g. 60Hz)
  - Continuously write to a JSON state file for the Live2D overlay to poll.

This file lives under `src/` so runtime no longer depends on a separate `test/` folder layout.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import socket
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any


# -----------------------------
# Specs / constraints (tweak here)
# -----------------------------


@dataclass(frozen=True)
class ParamSpec:
    min_v: float
    max_v: float
    max_vel: float  # units per second
    max_acc: float  # units per second^2
    omega: float  # rad/s (higher = snappier)


SPECS: dict[str, ParamSpec] = {
    # head rotation (degrees-ish)
    "angleX": ParamSpec(-30.0, 30.0, 180.0, 800.0, 10.0),
    "angleY": ParamSpec(-30.0, 30.0, 180.0, 800.0, 10.0),
    "angleZ": ParamSpec(-30.0, 30.0, 180.0, 800.0, 10.0),
    # eye gaze (-1..1)
    "eyeBallX": ParamSpec(-1.0, 1.0, 8.0, 60.0, 18.0),
    "eyeBallY": ParamSpec(-1.0, 1.0, 8.0, 60.0, 18.0),
    # eye open (0..1)
    "eyeLOpen": ParamSpec(0.0, 1.0, 15.0, 120.0, 22.0),
    "eyeROpen": ParamSpec(0.0, 1.0, 15.0, 120.0, 22.0),
    # mouth
    "mouthOpenY": ParamSpec(0.0, 1.0, 6.0, 50.0, 16.0),
    "mouthForm": ParamSpec(-1.0, 1.0, 6.0, 50.0, 16.0),
}


DEFAULT_STATE: dict[str, float] = {
    "angleX": 0.0,
    "angleY": 0.0,
    "angleZ": 0.0,
    "eyeBallX": 0.0,
    "eyeBallY": 0.0,
    "eyeLOpen": 1.0,
    "eyeROpen": 1.0,
    "mouthOpenY": 0.0,
    "mouthForm": 0.0,
}


# -----------------------------
# Helpers
# -----------------------------


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(data, encoding="utf-8")
    # On Windows, the overlay's frequent reads may keep an open handle briefly,
    # causing os.replace() to fail with PermissionError. Fall back to direct write.
    for attempt in range(5):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(0.01 * (attempt + 1))
        except Exception:
            break
    try:
        path.write_text(data, encoding="utf-8")
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except Exception:
            pass


def load_json(path: Path) -> Any | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def load_target_file(path: Path) -> dict[str, float] | None:
    j = load_json(path)
    if not isinstance(j, dict):
        return None
    out: dict[str, float] = {}
    for k in DEFAULT_STATE.keys():
        v = j.get(k)
        if isinstance(v, (int, float)) and math.isfinite(float(v)):
            out[k] = float(v)
    return out if out else None


@dataclass(frozen=True)
class MoveStep:
    ts: float
    target: dict[str, float]
    ttl_ms: int


@dataclass(frozen=True)
class MoveScript:
    moves: list[MoveStep]
    loop: bool = False


def load_move_script(path: Path) -> MoveScript | None:
    """
    Accepts either:
      - {"loop": bool, "moves": [ {ts, target, ttl_ms}, ... ]}
      - [ {ts, target, ttl_ms}, ... ]  (loop=false)
    """
    j = load_json(path)
    if j is None:
        return None

    loop = False
    moves_raw: Any
    if isinstance(j, list):
        moves_raw = j
    elif isinstance(j, dict) and isinstance(j.get("moves"), list):
        loop = bool(j.get("loop", False))
        moves_raw = j["moves"]
    else:
        return None

    moves: list[MoveStep] = []
    for item in moves_raw:
        if not isinstance(item, dict):
            continue
        ts = float(item.get("ts", len(moves) + 1))
        ttl_ms = int(item.get("ttl_ms", 1200))
        tgt_raw = item.get("target", {})
        if not isinstance(tgt_raw, dict):
            continue
        tgt: dict[str, float] = {}
        for k in DEFAULT_STATE.keys():
            v = tgt_raw.get(k)
            if isinstance(v, (int, float)) and math.isfinite(float(v)):
                tgt[k] = float(v)
        if not tgt:
            continue
        moves.append(MoveStep(ts=ts, target=tgt, ttl_ms=max(16, ttl_ms)))

    if not moves:
        return None
    return MoveScript(moves=moves, loop=loop)


def can_connect(host: str, port: int, timeout: float = 0.2) -> bool:
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except Exception:
        return False


class OrnsteinUhlenbeck:
    def __init__(self, rng: random.Random, theta: float, sigma: float) -> None:
        self.rng = rng
        self.theta = float(theta)
        self.sigma = float(sigma)
        self.x = 0.0

    def step(self, dt: float) -> float:
        # dx = theta*(mu-x)*dt + sigma*sqrt(dt)*N(0,1); mu=0
        self.x += (-self.theta * self.x) * dt + self.sigma * math.sqrt(max(1e-6, dt)) * self.rng.gauss(0.0, 1.0)
        return self.x


class BlinkGenerator:
    def __init__(self, rng: random.Random) -> None:
        self.rng = rng
        self.t = 0.0
        self.next_blink = self._schedule()
        self.phase = 0.0
        self.active = False

    def _schedule(self) -> float:
        # average blink every ~4 seconds, jittered
        return 2.5 + self.rng.random() * 3.5

    def step(self, dt: float) -> float:
        self.t += dt
        if not self.active and self.t >= self.next_blink:
            self.active = True
            self.phase = 0.0

        if not self.active:
            return 1.0

        self.phase += dt
        # simple blink curve over ~0.18s
        dur = 0.18
        x = self.phase / dur
        if x >= 1.0:
            self.active = False
            self.t = 0.0
            self.next_blink = self._schedule()
            return 1.0
        # close then open (triangle)
        y = 1.0 - (2.0 * x if x < 0.5 else 2.0 * (1.0 - x))
        return clamp(y, 0.0, 1.0)


class SecondOrderLimiter:
    def __init__(self, x0: float, spec: ParamSpec) -> None:
        self.x = float(x0)
        self.v = 0.0
        self.spec = spec

    def step(self, target: float, dt: float) -> float:
        target = clamp(float(target), self.spec.min_v, self.spec.max_v)
        dt = max(1e-4, float(dt))
        # critically damped-ish 2nd order (with velocity/acc clamps)
        # a = omega^2*(target - x) - 2*omega*v
        a = (self.spec.omega * self.spec.omega) * (target - self.x) - 2.0 * self.spec.omega * self.v
        a = clamp(a, -self.spec.max_acc, self.spec.max_acc)
        self.v = clamp(self.v + a * dt, -self.spec.max_vel, self.spec.max_vel)
        self.x = clamp(self.x + self.v * dt, self.spec.min_v, self.spec.max_v)
        return self.x


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--out",
        type=str,
        default=str(Path.cwd() / "aicomp_face_state.json"),
        help="Output state JSON path (polled by overlay).",
    )
    parser.add_argument(
        "--target",
        type=str,
        default=str(Path.cwd() / "aicomp_face_target.json"),
        help="Low-frequency target JSON path (written by ONNX inference).",
    )
    parser.add_argument(
        "--move",
        type=str,
        default=str(Path.cwd() / "move.json"),
        help="Move script JSON path. If exists & valid, it overrides --target/--demo.",
    )
    parser.add_argument("--rate", type=float, default=60.0, help="Output rate (Hz).")
    parser.add_argument("--target-rate", type=float, default=5.0, help="How often to reload target file (Hz).")
    parser.add_argument("--demo", action="store_true", help="Generate gentle demo motion if target missing/empty.")
    parser.add_argument("--exit-with-viewer", action="store_true", help="No-op in src/ layout (kept for compatibility).")
    parser.add_argument("--viewer-timeout-sec", type=float, default=12.0, help="No-op (kept for compatibility).")
    parser.add_argument("--seed", type=int, default=1234, help="Random seed for repeatable motion.")
    args = parser.parse_args()

    out_path = Path(args.out).resolve()
    target_path = Path(args.target).resolve()
    move_path = Path(args.move).resolve()

    rng = random.Random(int(args.seed))

    filters: dict[str, SecondOrderLimiter] = {k: SecondOrderLimiter(DEFAULT_STATE[k], SPECS[k]) for k in DEFAULT_STATE.keys()}
    head_noise_x = OrnsteinUhlenbeck(rng, theta=1.5, sigma=0.9)
    head_noise_y = OrnsteinUhlenbeck(rng, theta=1.7, sigma=0.9)
    head_noise_z = OrnsteinUhlenbeck(rng, theta=1.9, sigma=0.7)
    eye_noise_x = OrnsteinUhlenbeck(rng, theta=8.0, sigma=0.25)
    eye_noise_y = OrnsteinUhlenbeck(rng, theta=8.0, sigma=0.25)
    mouth_noise = OrnsteinUhlenbeck(rng, theta=6.0, sigma=0.12)
    blink = BlinkGenerator(rng)

    target: dict[str, float] = dict(DEFAULT_STATE)
    last_target_load = 0.0

    move_script: MoveScript | None = None
    move_mtime_ns: int | None = None
    move_idx = 0
    move_elapsed_ms = 0.0

    hz = max(1.0, float(args.rate))
    dt_nominal = 1.0 / hz
    target_reload_dt = 1.0 / max(0.5, float(args.target_rate))

    seq = 0
    t_prev = time.perf_counter()
    wrote_first = False

    print("[aicomp] face_controller.py (src)")
    print(f"[aicomp] out:    {out_path}")
    print(f"[aicomp] target: {target_path}")
    print(f"[aicomp] move:   {move_path}")
    print(f"[aicomp] rate:   {hz:.1f} Hz")
    print(f"[aicomp] target reload: {1.0/target_reload_dt:.1f} Hz")
    print("[aicomp] Ctrl+C to stop.")

    try:
        while True:
            t_now = time.perf_counter()
            dt = t_now - t_prev
            if dt <= 0:
                dt = dt_nominal
            t_prev = t_now

            # Hot-reload move.json if it exists
            try:
                mtime_ns = move_path.stat().st_mtime_ns if move_path.exists() else None
            except Exception:
                mtime_ns = None

            if mtime_ns is not None and mtime_ns != move_mtime_ns:
                loaded_move = load_move_script(move_path)
                move_mtime_ns = mtime_ns
                if loaded_move is not None:
                    move_script = loaded_move
                    move_idx = 0
                    move_elapsed_ms = 0.0
                    target = dict(DEFAULT_STATE)
                    target.update(move_script.moves[0].target)
                else:
                    move_script = None

            # Reload target file at low rate when not using move script
            if move_script is None and (t_now - last_target_load) >= target_reload_dt:
                last_target_load = t_now
                loaded = load_target_file(target_path)
                if loaded:
                    target.update(loaded)

            # Move script playback
            if move_script is not None and move_script.moves:
                move_elapsed_ms += dt * 1000.0
                cur = move_script.moves[move_idx]
                if move_elapsed_ms >= float(cur.ttl_ms):
                    move_elapsed_ms = 0.0
                    move_idx += 1
                    if move_idx >= len(move_script.moves):
                        move_idx = 0 if move_script.loop else len(move_script.moves) - 1
                    target.update(move_script.moves[move_idx].target)

            # micro motion offsets
            mx = head_noise_x.step(dt) * 0.6
            my = head_noise_y.step(dt) * 0.6
            mz = head_noise_z.step(dt) * 0.6
            ex = eye_noise_x.step(dt) * 0.08
            ey = eye_noise_y.step(dt) * 0.08
            mo = mouth_noise.step(dt) * 0.06

            blink_v = blink.step(dt)
            if isinstance(target.get("eyeLOpen"), (int, float)):
                target_eye_l = float(target["eyeLOpen"]) * blink_v
            else:
                target_eye_l = blink_v
            if isinstance(target.get("eyeROpen"), (int, float)):
                target_eye_r = float(target["eyeROpen"]) * blink_v
            else:
                target_eye_r = blink_v

            desired = dict(target)
            desired["angleX"] = float(desired.get("angleX", 0.0)) + mx
            desired["angleY"] = float(desired.get("angleY", 0.0)) + my
            desired["angleZ"] = float(desired.get("angleZ", 0.0)) + mz
            desired["eyeBallX"] = float(desired.get("eyeBallX", 0.0)) + ex
            desired["eyeBallY"] = float(desired.get("eyeBallY", 0.0)) + ey
            desired["mouthOpenY"] = clamp(float(desired.get("mouthOpenY", 0.0)) + abs(mo), 0.0, 1.0)
            desired["mouthForm"] = clamp(float(desired.get("mouthForm", 0.0)) + mo, -1.0, 1.0)
            desired["eyeLOpen"] = clamp(target_eye_l, 0.0, 1.0)
            desired["eyeROpen"] = clamp(target_eye_r, 0.0, 1.0)

            state: dict[str, float] = {}
            for k in DEFAULT_STATE.keys():
                state[k] = filters[k].step(desired.get(k, DEFAULT_STATE[k]), dt)

            seq += 1
            payload: dict[str, Any] = dict(state)
            payload["_meta"] = {"seq": seq, "ts": time.time()}
            atomic_write_json(out_path, payload)
            # Log params only, throttled (~every 2s at 60Hz). Keep stdout short to avoid log spam.
            if seq % 120 == 0:
                def _r2(x):
                    try:
                        return round(float(x), 2)
                    except Exception:
                        return x

                s = payload if isinstance(payload, dict) else {}
                sample = {
                    "angleX": _r2(s.get("angleX")),
                    "angleY": _r2(s.get("angleY")),
                    "angleZ": _r2(s.get("angleZ")),
                    "eyeBallX": _r2(s.get("eyeBallX")),
                    "eyeBallY": _r2(s.get("eyeBallY")),
                    "eyeLOpen": _r2(s.get("eyeLOpen")),
                    "eyeROpen": _r2(s.get("eyeROpen")),
                    "mouthOpenY": _r2(s.get("mouthOpenY")),
                    "mouthForm": _r2(s.get("mouthForm")),
                }
                print(f"[aicomp] face_params {sample}", flush=True)

            # maintain nominal rate
            sleep = dt_nominal - (time.perf_counter() - t_now)
            if sleep > 0:
                time.sleep(sleep)
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())


