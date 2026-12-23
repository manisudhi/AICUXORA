from __future__ import annotations

import asyncio
import gzip
import json
import queue
import sys
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from env.config import ALL_SCENARIOS, ROOT

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.network import get_network_payload
from backend.protocol import (
    ALL_CONTROLLERS,
    available_controllers,
    build_controller_ack_message,
    build_error_message,
    checkpoint_exists,
    parse_client_command,
    to_active_controller,
)
from backend.sim_process import SimManager


class _ClientHub:
    def __init__(self) -> None:
        self._clients: dict[WebSocket, asyncio.Queue[str]] = {}
        self._tasks: dict[WebSocket, asyncio.Task[None]] = {}

    async def _sender_loop(self, ws: WebSocket, q: asyncio.Queue[str]) -> None:
        try:
            while True:
                payload = await q.get()
                await ws.send_text(payload)
        except Exception:
            pass

    def register(self, ws: WebSocket, initial_tick_json: str | None = None) -> None:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=4)
        if initial_tick_json is not None:
            try:
                q.put_nowait(initial_tick_json)
            except asyncio.QueueFull:
                pass
        self._clients[ws] = q
        self._tasks[ws] = asyncio.create_task(self._sender_loop(ws, q))

    def unregister(self, ws: WebSocket) -> None:
        self._clients.pop(ws, None)
        task = self._tasks.pop(ws, None)
        if task is not None:
            task.cancel()

    def broadcast(self, msg_text: str, is_tick: bool) -> None:
        for ws, q in list(self._clients.items()):
            if is_tick and q.full():
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(msg_text)
            except asyncio.QueueFull:
                if not is_tick:
                    try:
                        q.get_nowait()
                        q.put_nowait(msg_text)
                    except Exception:
                        pass


class _ServerState:
    def __init__(self) -> None:
        self.sim: SimManager | None = None
        self.hub = _ClientHub()
        self.pump_task: asyncio.Task[None] | None = None
        self.latest_tick_json: str | None = None
        self.control_epoch: int = 1
        self.status: dict[str, Any] = {
            "control_epoch": 1,
            "controller": "fixed",
            "active_controller": "fixed_time",
            "preemption_enabled": False,
            "preempted_junctions": [],
            "ambulances": [],
            "scenario": "peak",
            "seed": 0,
            "speed": 1.0,
            "paused": False,
            "sim_time": 0.0,
        }


_state = _ServerState()


def _sanitize_preemption(item: dict[str, Any]) -> tuple[bool, list[dict[str, Any]]]:
    ctrl_name = str(item.get("controller", _state.status["controller"]))
    enabled = ctrl_name == "mappo_preempt"
    preempted = list(item.get("preempted_junctions", [])) if enabled else []
    return enabled, preempted


async def _pump_frames() -> None:
    try:
        while True:
            sim = _state.sim
            if sim is None:
                await asyncio.sleep(0.05)
                continue

            batch: list[dict[str, Any]] = []
            while True:
                try:
                    batch.append(sim.frame_queue.get_nowait())
                except queue.Empty:
                    break

            if not batch:
                await asyncio.sleep(0.01)
                continue

            non_ticks: list[dict[str, Any]] = []
            latest_tick: dict[str, Any] | None = None
            for item in batch:
                item_epoch = int(item.get("control_epoch", _state.control_epoch))
                if item_epoch < _state.control_epoch:
                    continue
                if item.get("type") == "tick":
                    latest_tick = item
                else:
                    non_ticks.append(item)

            for item in non_ticks:
                msg_type = item.get("type")
                if msg_type == "reset_done":
                    ctrl_name = str(item.get("controller", _state.status["controller"]))
                    enabled = ctrl_name == "mappo_preempt"
                    _state.status["scenario"] = item.get("scenario", _state.status["scenario"])
                    _state.status["seed"] = item.get("seed", _state.status["seed"])
                    _state.status["paused"] = False
                    _state.status["sim_time"] = 0.0
                    _state.status["preemption_enabled"] = enabled
                    _state.status["preempted_junctions"] = []
                    _state.status["ambulances"] = []
                elif msg_type == "status":
                    enabled, preempted = _sanitize_preemption(item)
                    item["preemption_enabled"] = enabled
                    item["preempted_junctions"] = preempted
                    item["active_controller"] = to_active_controller(str(item.get("controller", _state.status["controller"])))
                    for k in (
                        "control_epoch",
                        "controller",
                        "active_controller",
                        "scenario",
                        "seed",
                        "speed",
                        "paused",
                        "sim_time",
                        "ambulances",
                    ):
                        if k in item:
                            _state.status[k] = item[k]
                    _state.status["preemption_enabled"] = enabled
                    _state.status["preempted_junctions"] = preempted
                _state.hub.broadcast(json.dumps(item), is_tick=False)

            if latest_tick is not None:
                enabled, preempted = _sanitize_preemption(latest_tick)
                ctrl_name = str(latest_tick["controller"])
                active_ctrl = to_active_controller(ctrl_name)
                _state.status["control_epoch"] = int(latest_tick.get("control_epoch", _state.control_epoch))
                _state.status["controller"] = ctrl_name
                _state.status["active_controller"] = active_ctrl
                _state.status["scenario"] = latest_tick.get("scenario", _state.status["scenario"])
                _state.status["seed"] = latest_tick.get("seed", _state.status["seed"])
                _state.status["speed"] = latest_tick.get("speed", _state.status["speed"])
                _state.status["paused"] = latest_tick.get("paused", _state.status["paused"])
                _state.status["sim_time"] = latest_tick["t"]
                _state.status["preemption_enabled"] = enabled
                _state.status["preempted_junctions"] = preempted
                _state.status["ambulances"] = latest_tick.get("ambulances", [])
                wire_tick = {
                    "type": "tick",
                    "control_epoch": _state.status["control_epoch"],
                    "t": latest_tick["t"],
                    "controller": ctrl_name,
                    "active_controller": active_ctrl,
                    "preemption_enabled": enabled,
                    "preempted_junctions": preempted,
                    "ambulances": latest_tick.get("ambulances", []),
                    "vehicles": latest_tick["vehicles"],
                    "signals": latest_tick["signals"],
                    "kpis": latest_tick["kpis"],
                    "ambulance_routes": latest_tick.get("ambulance_routes", {}),
                }
                tick_json = json.dumps(wire_tick)
                _state.latest_tick_json = tick_json
                _state.hub.broadcast(tick_json, is_tick=True)
    except asyncio.CancelledError:
        pass


@asynccontextmanager
async def lifespan(app: FastAPI):
    get_network_payload()
    sim = SimManager(initial_scenario="peak", initial_seed=0, initial_controller="fixed")
    sim.start()
    _state.sim = sim
    _state.pump_task = asyncio.create_task(_pump_frames())
    try:
        yield
    finally:
        if _state.pump_task is not None:
            _state.pump_task.cancel()
            try:
                await _state.pump_task
            except asyncio.CancelledError:
                pass
            _state.pump_task = None
        if _state.sim is not None:
            _state.sim.stop(timeout=5.0)
            _state.sim = None


app = FastAPI(title="AICUXORA Traffic Control Server", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def get_health() -> dict[str, Any]:
    return {"ok": True, "sim_pid": _state.sim.pid if _state.sim else None}


@app.get("/network")
async def get_network() -> dict[str, Any]:
    return get_network_payload()


@app.get("/status")
async def get_status() -> dict[str, Any]:
    return {
        "controllers": list(ALL_CONTROLLERS),
        "available_controllers": available_controllers(),
        "scenarios": list(ALL_SCENARIOS),
        "checkpoint_exists": checkpoint_exists(),
        "control_epoch": _state.status["control_epoch"],
        "controller": _state.status["controller"],
        "active_controller": _state.status["active_controller"],
        "preemption_enabled": _state.status["preemption_enabled"],
        "preempted_junctions": _state.status["preempted_junctions"],
        "ambulances": _state.status["ambulances"],
        "scenario": _state.status["scenario"],
        "seed": _state.status["seed"],
        "speed": _state.status["speed"],
        "paused": _state.status["paused"],
        "sim_time": _state.status["sim_time"],
    }


@lru_cache(maxsize=2)
def _load_replay_bytes(mtime_ns: int) -> bytes:
    replay_path = ROOT / "results" / "replay" / "comparison.json.gz"
    with gzip.open(replay_path, "rb") as fh:
        return fh.read()


@app.get("/replay")
def get_replay() -> Response:
    replay_path = ROOT / "results" / "replay" / "comparison.json.gz"
    if not replay_path.exists():
        raise HTTPException(status_code=404, detail=f"Replay file not found: {replay_path}")
    raw = _load_replay_bytes(replay_path.stat().st_mtime_ns)
    return Response(content=raw, media_type="application/json")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await websocket.accept()
    _state.hub.register(websocket, _state.latest_tick_json)
    try:
        while True:
            raw = await websocket.receive_text()
            cmd, err = parse_client_command(raw)
            if err is not None or cmd is None:
                await websocket.send_text(json.dumps(build_error_message(err or "Invalid command.")))
                continue
            if cmd["cmd"] == "set_controller":
                _state.control_epoch += 1
                new_ctrl = str(cmd["value"])
                _state.status["control_epoch"] = _state.control_epoch
                _state.status["controller"] = new_ctrl
                _state.status["active_controller"] = to_active_controller(new_ctrl)
                _state.status["preemption_enabled"] = new_ctrl == "mappo_preempt"
                _state.status["preempted_junctions"] = []
                _state.latest_tick_json = None
                cmd["epoch"] = _state.control_epoch
                if _state.sim is not None:
                    _state.sim.send_command(cmd)
                ack = build_controller_ack_message(_state.control_epoch, new_ctrl)
                _state.hub.broadcast(json.dumps(ack), is_tick=False)
                continue
            if cmd["cmd"] == "reset":
                _state.control_epoch += 1
                _state.status["control_epoch"] = _state.control_epoch
                _state.status["preempted_junctions"] = []
                _state.status["ambulances"] = []
                _state.latest_tick_json = None
                cmd["epoch"] = _state.control_epoch
            if _state.sim is not None:
                _state.sim.send_command(cmd)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        _state.hub.unregister(websocket)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.server:app", host="0.0.0.0", port=8000, log_level="info")
