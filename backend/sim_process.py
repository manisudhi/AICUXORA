"""Isolated 'spawn' SUMO simulation worker process for the FastAPI backend."""

from __future__ import annotations

import ctypes
import multiprocessing as mp
import os
import queue
import sys
import time
from dataclasses import dataclass
from typing import Any

from env.config import ROOT

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.protocol import (  # noqa: E402
    MAX_SPEED,
    MIN_SPEED,
    CHECKPOINT_PATH,
    build_error_message,
    build_reset_done_message,
    checkpoint_exists,
)
from baselines.actuated import ActuatedController  # noqa: E402
from baselines.base import BaseController  # noqa: E402
from baselines.fixed_time import FixedTimeController  # noqa: E402
from baselines.max_pressure import MaxPressureController  # noqa: E402
from baselines.preemption import PreemptionWrapper  # noqa: E402
from env.config import JUNCTIONS  # noqa: E402
from env.traffic_env import TrafficEnv  # noqa: E402
from marl.infer import MARLController  # noqa: E402


@dataclass
class _WorkerState:
    controller_name: str = "fixed"
    scenario: str = "peak"
    seed: int = 0
    speed: float = 1.0
    paused: bool = False
    shutdown: bool = False
    warming_up: bool = False
    pending_controller: str | None = None
    pending_reset: tuple[str, int] | None = None
    pending_spawn_ambulance: int = 0
    parent_pid: int = 0
    last_parent_check: float = 0.0
    amb_route_cache: dict[str, list[str]] | None = None


def _is_parent_alive(parent_pid: int) -> bool:
    """Return False if the parent backend process has exited."""
    if parent_pid <= 0:
        return True
    if os.name == "nt":
        k32 = ctypes.windll.kernel32
        SYNCHRONIZE = 0x00100000
        WAIT_TIMEOUT = 0x00000102
        handle = k32.OpenProcess(SYNCHRONIZE, False, int(parent_pid))
        if not handle:
            return False
        try:
            return k32.WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
        finally:
            k32.CloseHandle(handle)
    return os.getppid() == parent_pid


def _create_controller(name: str, env: TrafficEnv | None = None) -> BaseController:
    if name == "fixed":
        return FixedTimeController()
    if name == "actuated":
        return ActuatedController()
    if name == "maxpressure":
        return MaxPressureController()
    if name == "mappo":
        if not checkpoint_exists():
            raise ValueError(f"Controller '{name}' requires checkpoints/mappo_best.pt.")
        return MARLController(checkpoint_path=CHECKPOINT_PATH, name="mappo")
    if name == "mappo_preempt":
        if not checkpoint_exists():
            raise ValueError(f"Controller '{name}' requires checkpoints/mappo_best.pt.")
        base = MARLController(checkpoint_path=CHECKPOINT_PATH, name="mappo")
        return PreemptionWrapper(base, env=env, name="mappo_preempt")
    raise ValueError(f"Unknown controller '{name}'.")


def _preempted_junctions(ctrl: BaseController) -> list[str]:
    if isinstance(ctrl, PreemptionWrapper):
        return ctrl.active_junctions
    return []


def _build_status_payload(
    env: TrafficEnv,
    state: _WorkerState,
    ctrl: BaseController | None = None,
) -> dict[str, Any]:
    return {
        "type": "status",
        "controller": state.controller_name,
        "scenario": env.scenario,
        "seed": env.seed,
        "speed": state.speed,
        "paused": state.paused,
        "sim_time": env.sim_time,
        "preempted_junctions": _preempted_junctions(ctrl) if ctrl is not None else [],
    }


def _collect_ambulance_routes(
    env: TrafficEnv,
    state: _WorkerState,
    vehicles: list[dict[str, Any]],
) -> dict[str, list[str]]:
    if state.amb_route_cache is None:
        state.amb_route_cache = {}
    active_ambs = [v["id"] for v in vehicles if v.get("type") == "ambulance"]
    active_set = set(active_ambs)
    # Prune completed ambulances
    for vid in list(state.amb_route_cache.keys()):
        if vid not in active_set:
            state.amb_route_cache.pop(vid, None)
    routes_out: dict[str, list[str]] = {}
    for vid in active_ambs:
        if vid not in state.amb_route_cache:
            try:
                if env._traci is not None:
                    state.amb_route_cache[vid] = [
                        e for e in env._traci.vehicle.getRoute(vid) if not e.startswith(":")
                    ]
            except Exception:
                state.amb_route_cache[vid] = []
        routes_out[vid] = state.amb_route_cache.get(vid, [])
    return routes_out


def _build_tick_payload(
    env: TrafficEnv,
    state: _WorkerState,
    ctrl: BaseController | None = None,
) -> dict[str, Any]:
    snap = env.snapshot()
    kpis = env.get_metrics()
    amb_routes = _collect_ambulance_routes(env, state, snap["vehicles"])
    return {
        "type": "tick",
        "t": snap["t"],
        "controller": state.controller_name,
        "vehicles": snap["vehicles"],
        "signals": snap["signals"],
        "kpis": kpis,
        "ambulance_routes": amb_routes,
        "preempted_junctions": _preempted_junctions(ctrl) if ctrl is not None else [],
        "paused": state.paused,
        "speed": state.speed,
        "scenario": env.scenario,
        "seed": env.seed,
    }


def _emit_frame(frame_queue: mp.Queue, payload: dict[str, Any]) -> None:
    """Push a frame/event to the backend queue without blocking forever."""
    try:
        frame_queue.put_nowait(payload)
    except queue.Full:
        # Drop oldest tick if full, then retry
        try:
            frame_queue.get_nowait()
        except queue.Empty:
            pass
        try:
            frame_queue.put_nowait(payload)
        except queue.Full:
            pass


def _drain_commands(cmd_queue: mp.Queue, state: _WorkerState, frame_queue: mp.Queue) -> bool:
    """Process immediate state flags (pause, speed) and queue structural commands.

    Returns True if a state/status change occurred (used to notify clients if paused).
    """
    now = time.monotonic()
    if state.parent_pid > 0 and (now - state.last_parent_check) >= 0.25:
        state.last_parent_check = now
        if not _is_parent_alive(state.parent_pid):
            state.shutdown = True
            return True

    changed = False
    while True:
        try:
            msg = cmd_queue.get_nowait()
        except queue.Empty:
            break
        if not isinstance(msg, dict):
            continue
        cmd = msg.get("cmd")
        if cmd == "shutdown":
            state.shutdown = True
            changed = True
        elif cmd == "pause":
            new_paused = bool(msg.get("value", False))
            if new_paused != state.paused:
                state.paused = new_paused
                changed = True
        elif cmd == "set_speed":
            val = float(msg.get("value", 1.0))
            val = max(MIN_SPEED, min(MAX_SPEED, val))
            if abs(val - state.speed) > 1e-6:
                state.speed = val
                changed = True
        elif cmd == "set_controller":
            state.pending_controller = str(msg.get("value"))
        elif cmd == "reset":
            state.pending_reset = (str(msg.get("scenario", state.scenario)), int(msg.get("seed", 0)))
            state.paused = False
            changed = True
        elif cmd == "spawn_ambulance":
            state.pending_spawn_ambulance += 1
        else:
            _emit_frame(frame_queue, build_error_message(f"Unhandled command '{cmd}'."))
    return changed


def _apply_controller_switch(
    env: TrafficEnv,
    state: _WorkerState,
    current_ctrl: BaseController,
    new_name: str,
    frame_queue: mp.Queue,
) -> BaseController:
    if new_name == state.controller_name:
        return current_ctrl
    try:
        new_ctrl = _create_controller(new_name, env=env)
    except ValueError as exc:
        _emit_frame(frame_queue, build_error_message(str(exc)))
        return current_ctrl

    # Clear any active preemption overrides before switching
    if isinstance(current_ctrl, PreemptionWrapper):
        current_ctrl.release_all()
    for jid in JUNCTIONS:
        env.set_preemption(jid, False)

    # Hand control back to env when switching away from actuated, or enable for actuated
    use_actuated = bool(getattr(new_ctrl, "uses_sumo_actuated", False))
    env.set_sumo_actuated(use_actuated)
    new_ctrl.reset()
    state.controller_name = new_name
    return new_ctrl


def _sim_worker_main(
    cmd_queue: mp.Queue,
    frame_queue: mp.Queue,
    initial_scenario: str = "peak",
    initial_seed: int = 0,
    initial_controller: str = "fixed",
    parent_pid: int = 0,
) -> None:
    """Entry point for the spawned SUMO simulation process."""
    state = _WorkerState(
        controller_name=initial_controller,
        scenario=initial_scenario,
        seed=int(initial_seed),
        parent_pid=int(parent_pid),
    )

    env = TrafficEnv(
        scenario=state.scenario,
        seed=state.seed,
        gui=False,
        horizon=None,
        split="train",
    )
    ctrl = _create_controller(state.controller_name, env=env)

    def _run_fast_warmup(
        cur_obs: dict[str, Any],
        cur_info: dict[str, Any],
        warmup_sec: int = 120,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        if state.scenario != "peak" or warmup_sec <= 0:
            return cur_obs, cur_info
        state.warming_up = True
        try:
            steps = max(1, warmup_sec // 5)
            for _ in range(steps):
                _drain_commands(cmd_queue, state, frame_queue)
                if state.shutdown or state.pending_reset is not None:
                    break
                acts = ctrl.act(cur_obs, cur_info)
                cur_obs, _, _, cur_info = env.step(acts)
        finally:
            state.warming_up = False
        return cur_obs, cur_info

    def on_tick(cur_env: TrafficEnv) -> None:
        if state.warming_up:
            return
        step_start = time.monotonic()
        _drain_commands(cmd_queue, state, frame_queue)
        if state.shutdown or state.pending_reset is not None:
            return
        _emit_frame(frame_queue, _build_tick_payload(cur_env, state, ctrl))

        # Wait while paused, waking immediately on unpause, reset, or shutdown
        if state.paused and not state.shutdown and state.pending_reset is None:
            _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl))
        while state.paused and not state.shutdown and state.pending_reset is None:
            time.sleep(0.03)
            if _drain_commands(cmd_queue, state, frame_queue):
                _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl))
                step_start = time.monotonic()

        if state.shutdown or state.pending_reset is not None:
            return

        # Real-time pacing: 1 sim second takes (1.0 / speed) wall seconds
        while not state.shutdown and state.pending_reset is None:
            if state.paused:
                _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl))
                while state.paused and not state.shutdown and state.pending_reset is None:
                    time.sleep(0.03)
                    if _drain_commands(cmd_queue, state, frame_queue):
                        _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl))
                        step_start = time.monotonic()
                break

            target_dt = 1.0 / max(MIN_SPEED, state.speed)
            elapsed = time.monotonic() - step_start
            remaining = target_dt - elapsed
            if remaining <= 0.0:
                break
            time.sleep(min(0.02, remaining))
            _drain_commands(cmd_queue, state, frame_queue)

    env.set_tick_callback(on_tick)

    try:
        obs, info = env.reset(scenario=state.scenario, seed=state.seed)
        ctrl.reset()
        env.set_sumo_actuated(bool(getattr(ctrl, "uses_sumo_actuated", False)))
        obs, info = _run_fast_warmup(obs, info, warmup_sec=120)
        _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl))

        while not state.shutdown:
            _drain_commands(cmd_queue, state, frame_queue)
            if state.shutdown:
                break

            # Handle pause if already paused between env.step() calls
            if state.paused and not state.shutdown and state.pending_reset is None:
                _emit_frame(frame_queue, _build_status_payload(env, state, ctrl))
            while state.paused and not state.shutdown and state.pending_reset is None:
                time.sleep(0.03)
                if _drain_commands(cmd_queue, state, frame_queue):
                    _emit_frame(frame_queue, _build_status_payload(env, state, ctrl))

            if state.shutdown:
                break

            # Apply reset between env.step() calls
            if state.pending_reset is not None:
                sc, sd = state.pending_reset
                state.pending_reset = None
                state.pending_spawn_ambulance = 0
                state.amb_route_cache = {}
                state.scenario = sc
                state.seed = int(sd)
                obs, info = env.reset(scenario=state.scenario, seed=state.seed)
                for jid in JUNCTIONS:
                    env.set_preemption(jid, False)
                ctrl.reset()
                env.set_sumo_actuated(bool(getattr(ctrl, "uses_sumo_actuated", False)))
                obs, info = _run_fast_warmup(obs, info, warmup_sec=120)
                _emit_frame(frame_queue, build_reset_done_message(state.scenario, state.seed))
                _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl))
                continue

            # Apply controller switch between env.step() calls
            if state.pending_controller is not None:
                target_ctrl = state.pending_controller
                state.pending_controller = None
                prev_actuated = env._actuated_mode
                ctrl = _apply_controller_switch(env, state, ctrl, target_ctrl, frame_queue)
                if prev_actuated and not env._actuated_mode:
                    # Refresh stale actuated timing/mask fields before calling the new controller
                    info["current_phase"] = dict(env._current_phase)
                    info["time_in_phase"] = dict(env._time_in_phase)
                    info["action_mask"] = {j: env._compute_action_mask(j) for j in JUNCTIONS}
                _emit_frame(frame_queue, _build_status_payload(env, state, ctrl))

            # Spawn any queued ambulances between env.step() calls
            while state.pending_spawn_ambulance > 0:
                state.pending_spawn_ambulance -= 1
                try:
                    env.spawn_ambulance()
                except Exception as exc:
                    _emit_frame(frame_queue, build_error_message(f"Failed to spawn ambulance: {exc}"))

            actions = ctrl.act(obs, info)
            obs, _, _, info = env.step(actions)

            # Note: reset/controller commands may have arrived during step() tick callbacks
            if state.pending_reset is not None or state.shutdown:
                continue
    finally:
        env.close()


class SimManager:
    """Lifecycle and IPC manager for the spawned SUMO process."""

    def __init__(
        self,
        initial_scenario: str = "peak",
        initial_seed: int = 0,
        initial_controller: str = "fixed",
    ) -> None:
        self._ctx = mp.get_context("spawn")
        self.cmd_queue: mp.Queue = self._ctx.Queue(maxsize=128)
        self.frame_queue: mp.Queue = self._ctx.Queue(maxsize=64)
        self._initial_scenario = initial_scenario
        self._initial_seed = int(initial_seed)
        self._initial_controller = initial_controller
        self._proc: mp.Process | None = None

    def start(self) -> None:
        if self._proc is not None and self._proc.is_alive():
            return
        self._proc = self._ctx.Process(
            target=_sim_worker_main,
            args=(
                self.cmd_queue,
                self.frame_queue,
                self._initial_scenario,
                self._initial_seed,
                self._initial_controller,
                os.getpid(),
            ),
            daemon=False,
            name="aicuxora-sumo-sim",
        )
        self._proc.start()

    def send_command(self, cmd: dict[str, Any]) -> None:
        try:
            self.cmd_queue.put_nowait(cmd)
        except queue.Full:
            pass

    def stop(self, timeout: float = 5.0) -> None:
        if self._proc is None:
            return
        if self._proc.is_alive():
            try:
                self.cmd_queue.put_nowait({"cmd": "shutdown"})
            except Exception:
                pass
            self._proc.join(timeout=timeout)
            if self._proc.is_alive():
                self._proc.terminate()
                self._proc.join(timeout=2.0)
        self._proc = None

    @property
    def pid(self) -> int | None:
        if self._proc is not None and self._proc.is_alive():
            return self._proc.pid
        return None
