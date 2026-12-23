from __future__ import annotations

import ctypes
import multiprocessing as mp
import os
import queue
import sys
import time
from dataclasses import dataclass, field
from typing import Any

from env.config import ROOT

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.preemption import AmbulanceTracker, LivePreemptionWrapper
from baselines.emergency import AntiStarvationGuard
from backend.protocol import (
    CHECKPOINT_PATH,
    MAX_SPEED,
    MIN_SPEED,
    build_error_message,
    build_reset_done_message,
    checkpoint_exists,
    to_active_controller,
)
from baselines.actuated import ActuatedController
from baselines.base import BaseController
from baselines.fixed_time import FixedTimeController
from baselines.max_pressure import MaxPressureController
from env.config import DEFAULT_HORIZON, JUNCTIONS
from env.traffic_env import TrafficEnv
from marl.infer import MARLController


@dataclass
class _WorkerState:
    controller_name: str = "fixed"
    control_epoch: int = 1
    scenario: str = "peak"
    seed: int = 0
    speed: float = 1.0
    paused: bool = False
    shutdown: bool = False
    warming_up: bool = False
    pending_controller: tuple[str, int] | None = None
    pending_reset: tuple[str, int, int] | None = None
    pending_spawn_ambulance: int = 0
    parent_pid: int = 0
    last_parent_check: float = 0.0
    amb_route_cache: dict[str, list[str]] | None = None
    amb_tracker: AmbulanceTracker = field(default_factory=AmbulanceTracker)


def _is_parent_alive(parent_pid: int) -> bool:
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
        return AntiStarvationGuard(
            MARLController(checkpoint_path=CHECKPOINT_PATH, name="mappo"),
            env=env,
            name="mappo",
        )
    if name == "mappo_preempt":
        if not checkpoint_exists():
            raise ValueError(f"Controller '{name}' requires checkpoints/mappo_best.pt.")
        base = AntiStarvationGuard(
            MARLController(checkpoint_path=CHECKPOINT_PATH, name="mappo"),
            env=env,
            name="mappo",
        )
        return LivePreemptionWrapper(base, env=env, name="mappo_preempt")
    raise ValueError(f"Unknown controller '{name}'.")


def _preemption_state(
    state: _WorkerState,
    ctrl: BaseController | None,
) -> tuple[bool, list[dict[str, Any]]]:
    enabled = state.controller_name == "mappo_preempt"
    if enabled and isinstance(ctrl, LivePreemptionWrapper):
        return True, ctrl.preempted_junctions_details
    return enabled, []


def _collect_ambulance_routes(
    env: TrafficEnv,
    state: _WorkerState,
    vehicles: list[dict[str, Any]],
) -> dict[str, list[str]]:
    if state.amb_route_cache is None:
        state.amb_route_cache = {}
    active_ambs = [v["id"] for v in vehicles if v.get("type") == "ambulance"]
    active_set = set(active_ambs)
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


def _build_ambulance_telemetry(
    env: TrafficEnv,
    state: _WorkerState,
    ctrl: BaseController | None,
    preempted: list[dict[str, Any]],
    last_info: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    preempted_ids: set[str] = set()
    for p in preempted:
        if p.get("target_amb_id"):
            preempted_ids.add(str(p["target_amb_id"]))
        for cid in p.get("compatible_amb_ids", []):
            if cid:
                preempted_ids.add(str(cid))
    ambulances_info = last_info.get("ambulances", []) if last_info else []
    if isinstance(ctrl, LivePreemptionWrapper) and state.controller_name == "mappo_preempt":
        telemetry, _, _ = ctrl.tracker.update_from_env(
            env,
            float(env.sim_time),
            ambulances_info,
            preempted_ids,
        )
        return telemetry
    telemetry, _, _ = state.amb_tracker.update_from_env(
        env,
        float(env.sim_time),
        ambulances_info,
        set(),
    )
    return telemetry


def _build_status_payload(
    env: TrafficEnv,
    state: _WorkerState,
    ctrl: BaseController | None = None,
    last_info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    preemption_enabled, preempted = _preemption_state(state, ctrl)
    ambulances = _build_ambulance_telemetry(env, state, ctrl, preempted, last_info)
    return {
        "type": "status",
        "control_epoch": int(state.control_epoch),
        "controller": state.controller_name,
        "active_controller": to_active_controller(state.controller_name),
        "preemption_enabled": preemption_enabled,
        "preempted_junctions": preempted,
        "ambulances": ambulances,
        "scenario": env.scenario,
        "seed": env.seed,
        "speed": state.speed,
        "paused": state.paused,
        "sim_time": env.sim_time,
    }


def _build_tick_payload(
    env: TrafficEnv,
    state: _WorkerState,
    ctrl: BaseController | None = None,
    last_info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    snap = env.snapshot()
    kpis = env.get_metrics()
    amb_routes = _collect_ambulance_routes(env, state, snap["vehicles"])
    preemption_enabled, preempted = _preemption_state(state, ctrl)
    ambulances = _build_ambulance_telemetry(env, state, ctrl, preempted, last_info)
    return {
        "type": "tick",
        "control_epoch": int(state.control_epoch),
        "t": snap["t"],
        "controller": state.controller_name,
        "active_controller": to_active_controller(state.controller_name),
        "preemption_enabled": preemption_enabled,
        "preempted_junctions": preempted,
        "ambulances": ambulances,
        "vehicles": snap["vehicles"],
        "signals": snap["signals"],
        "kpis": kpis,
        "ambulance_routes": amb_routes,
        "paused": state.paused,
        "speed": state.speed,
        "scenario": env.scenario,
        "seed": env.seed,
    }


def _emit_frame(frame_queue: mp.Queue, payload: dict[str, Any]) -> None:
    try:
        frame_queue.put_nowait(payload)
    except queue.Full:
        try:
            frame_queue.get_nowait()
        except queue.Empty:
            pass
        try:
            frame_queue.put_nowait(payload)
        except queue.Full:
            pass


def _drain_commands(cmd_queue: mp.Queue, state: _WorkerState, frame_queue: mp.Queue) -> bool:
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
            target = str(msg.get("value"))
            epoch = int(msg.get("epoch", state.control_epoch + 1))
            state.pending_controller = (target, epoch)
            changed = True
        elif cmd == "reset":
            sc = str(msg.get("scenario", state.scenario))
            sd = int(msg.get("seed", 0))
            epoch = int(msg.get("epoch", state.control_epoch + 1))
            state.pending_reset = (sc, sd, epoch)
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
    new_epoch: int,
    frame_queue: mp.Queue,
) -> BaseController:
    if isinstance(current_ctrl, LivePreemptionWrapper):
        current_ctrl.reset_preemption_state()
    for jid in JUNCTIONS:
        env.set_preemption(jid, False)

    state.control_epoch = max(state.control_epoch, int(new_epoch))

    if new_name == state.controller_name:
        if hasattr(current_ctrl, "reset_preemption_state"):
            current_ctrl.reset_preemption_state()
        return current_ctrl

    try:
        new_ctrl = _create_controller(new_name, env=env)
    except ValueError as exc:
        _emit_frame(frame_queue, build_error_message(str(exc)))
        return current_ctrl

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
    state = _WorkerState(
        controller_name=initial_controller,
        control_epoch=1,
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
    last_info: dict[str, Any] = {}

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
                if state.pending_controller is not None:
                    t_ctrl, t_epoch = state.pending_controller
                    state.pending_controller = None
                    ctrl_ref[0] = _apply_controller_switch(
                        env, state, ctrl_ref[0], t_ctrl, t_epoch, frame_queue
                    )
                acts = ctrl_ref[0].act(cur_obs, cur_info)
                cur_obs, _, _, cur_info = env.step(acts)
        finally:
            state.warming_up = False
        return cur_obs, cur_info

    ctrl_ref: list[BaseController] = [ctrl]

    def on_tick(cur_env: TrafficEnv) -> None:
        if state.warming_up:
            return
        step_start = time.monotonic()
        _drain_commands(cmd_queue, state, frame_queue)
        if state.shutdown or state.pending_reset is not None:
            return
        if state.pending_controller is not None:
            return
        _emit_frame(frame_queue, _build_tick_payload(cur_env, state, ctrl_ref[0], last_info))

        if state.paused and not state.shutdown and state.pending_reset is None:
            _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl_ref[0], last_info))
        while state.paused and not state.shutdown and state.pending_reset is None:
            time.sleep(0.03)
            if _drain_commands(cmd_queue, state, frame_queue):
                if state.pending_controller is None:
                    _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl_ref[0], last_info))
                step_start = time.monotonic()

        if state.shutdown or state.pending_reset is not None:
            return

        while not state.shutdown and state.pending_reset is None:
            if state.paused:
                _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl_ref[0], last_info))
                while state.paused and not state.shutdown and state.pending_reset is None:
                    time.sleep(0.03)
                    if _drain_commands(cmd_queue, state, frame_queue):
                        if state.pending_controller is None:
                            _emit_frame(frame_queue, _build_status_payload(cur_env, state, ctrl_ref[0], last_info))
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

    def _reset_simulation(scenario: str, seed: int, warmup_sec: int) -> tuple[dict[str, Any], dict[str, Any]]:
        state.pending_spawn_ambulance = 0
        state.amb_route_cache = {}
        state.amb_tracker.reset()
        state.scenario = scenario
        state.seed = int(seed)
        next_obs, next_info = env.reset(scenario=state.scenario, seed=state.seed)
        if isinstance(ctrl_ref[0], LivePreemptionWrapper):
            ctrl_ref[0].reset_preemption_state()
        for jid in JUNCTIONS:
            env.set_preemption(jid, False)
        ctrl_ref[0].reset()
        env.set_sumo_actuated(bool(getattr(ctrl_ref[0], "uses_sumo_actuated", False)))
        next_obs, next_info = _run_fast_warmup(next_obs, next_info, warmup_sec=warmup_sec)
        return next_obs, next_info

    try:
        obs, info = env.reset(scenario=state.scenario, seed=state.seed)
        last_info = info
        ctrl_ref[0].reset()
        env.set_sumo_actuated(bool(getattr(ctrl_ref[0], "uses_sumo_actuated", False)))
        obs, info = _run_fast_warmup(obs, info, warmup_sec=120)
        last_info = info
        _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl_ref[0], last_info))

        while not state.shutdown:
            _drain_commands(cmd_queue, state, frame_queue)
            if state.shutdown:
                break

            if state.pending_controller is not None:
                target_ctrl, target_epoch = state.pending_controller
                state.pending_controller = None
                prev_actuated = env._actuated_mode
                ctrl_ref[0] = _apply_controller_switch(
                    env, state, ctrl_ref[0], target_ctrl, target_epoch, frame_queue
                )
                if prev_actuated and not env._actuated_mode:
                    info["current_phase"] = dict(env._current_phase)
                    info["time_in_phase"] = dict(env._time_in_phase)
                    info["action_mask"] = {j: env._compute_action_mask(j) for j in JUNCTIONS}
                    last_info = info
                _emit_frame(frame_queue, _build_status_payload(env, state, ctrl_ref[0], last_info))
                _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl_ref[0], last_info))

            if state.paused and not state.shutdown and state.pending_reset is None:
                _emit_frame(frame_queue, _build_status_payload(env, state, ctrl_ref[0], last_info))
            while state.paused and not state.shutdown and state.pending_reset is None:
                time.sleep(0.03)
                if _drain_commands(cmd_queue, state, frame_queue):
                    if state.pending_controller is not None:
                        target_ctrl, target_epoch = state.pending_controller
                        state.pending_controller = None
                        prev_actuated = env._actuated_mode
                        ctrl_ref[0] = _apply_controller_switch(
                            env, state, ctrl_ref[0], target_ctrl, target_epoch, frame_queue
                        )
                        if prev_actuated and not env._actuated_mode:
                            info["current_phase"] = dict(env._current_phase)
                            info["time_in_phase"] = dict(env._time_in_phase)
                            info["action_mask"] = {j: env._compute_action_mask(j) for j in JUNCTIONS}
                            last_info = info
                        _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl_ref[0], last_info))
                    _emit_frame(frame_queue, _build_status_payload(env, state, ctrl_ref[0], last_info))

            if state.shutdown:
                break

            if state.pending_reset is not None:
                sc, sd, epoch = state.pending_reset
                state.pending_reset = None
                state.control_epoch = max(state.control_epoch, int(epoch))
                obs, info = _reset_simulation(sc, sd, warmup_sec=120)
                last_info = info
                _emit_frame(
                    frame_queue,
                    build_reset_done_message(
                        state.scenario,
                        state.seed,
                        control_epoch=state.control_epoch,
                        controller=state.controller_name,
                    ),
                )
                _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl_ref[0], last_info))
                continue

            while state.pending_spawn_ambulance > 0:
                state.pending_spawn_ambulance -= 1
                try:
                    env.spawn_ambulance()
                except Exception as exc:
                    _emit_frame(frame_queue, build_error_message(f"Failed to spawn ambulance: {exc}"))

            actions = ctrl_ref[0].act(obs, info)
            obs, _, _, info = env.step(actions)
            last_info = info

            if state.pending_reset is not None or state.shutdown:
                continue

            if env.sim_time >= float(DEFAULT_HORIZON):
                obs, info = _reset_simulation(
                    state.scenario,
                    state.seed,
                    warmup_sec=120 if state.scenario == "peak" else 0,
                )
                last_info = info
                _emit_frame(
                    frame_queue,
                    build_reset_done_message(
                        state.scenario,
                        state.seed,
                        control_epoch=state.control_epoch,
                        controller=state.controller_name,
                    ),
                )
                _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl_ref[0], last_info))
                continue

            if env._traci is not None:
                try:
                    min_expected = int(env._traci.simulation.getMinExpectedNumber())
                except Exception:
                    min_expected = 1
                if min_expected <= 0:
                    obs, info = _reset_simulation(state.scenario, state.seed, warmup_sec=0)
                    last_info = info
                    _emit_frame(
                        frame_queue,
                        build_reset_done_message(
                            state.scenario,
                            state.seed,
                            control_epoch=state.control_epoch,
                            controller=state.controller_name,
                        ),
                    )
                    _emit_frame(frame_queue, _build_tick_payload(env, state, ctrl_ref[0], last_info))
    finally:
        env.close()


class SimManager:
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
