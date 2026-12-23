"""FastAPI WebSocket & REST server for AICUXORA live 3D traffic demo."""

from __future__ import annotations

import asyncio
import gzip
import json
import queue
import sys
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Any

from fastapi import FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from env.config import ALL_SCENARIOS, ROOT

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.network import get_network_payload  # noqa: E402
from backend.protocol import (  # noqa: E402
    ALL_CONTROLLERS,
    available_controllers,
    build_error_message,
    checkpoint_exists,
    parse_client_command,
)
from backend.sim_process import SimManager  # noqa: E402


class _ClientHub:
    """Manages multiple WebSocket clients with per-client latest-frame queues."""

    def __init__(self) -> None:
        self._clients: dict[WebSocket, asyncio.Queue[str]] = {}
        self._tasks: dict[WebSocket, asyncio.Task[None]] = {}

    def register(self, ws: WebSocket, initial_tick_json: str | None) -> None:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=4)
        if initial_tick_json is not None:
            q.put_nowait(initial_tick_json)
        self._clients[ws] = q
        self._tasks[ws] = asyncio.create_task(self._sender_loop(ws, q))

    def unregister(self, ws: WebSocket) -> None:
        task = self._tasks.pop(ws, None)
        if task is not None and not task.done():
            task.cancel()
        self._clients.pop(ws, None)

    async def _sender_loop(self, ws: WebSocket, q: asyncio.Queue[str]) -> None:
        try:
            while True:
                msg_text = await q.get()
                await ws.send_text(msg_text)
        except asyncio.CancelledError:
            pass
        except Exception:
            pass

    def broadcast(self, msg_text: str, is_tick: bool) -> None:
        for ws, q in list(self._clients.items()):
            if is_tick and q.full():
                # Drop oldest buffered frame for slow client so latency stays low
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
        self.status: dict[str, Any] = {
            "controller": "fixed",
            "scenario": "peak",
            "seed": 0,
            "speed": 1.0,
            "paused": False,
            "sim_time": 0.0,
            "preempted_junctions": [],
        }


_state = _ServerState()


async def _pump_frames() -> None:
    """Drain frames/events from the spawned SUMO process without blocking asyncio."""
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

            # Keep non-tick control messages in order, coalesce bursty ticks to latest
            non_ticks: list[dict[str, Any]] = []
            latest_tick: dict[str, Any] | None = None
            for item in batch:
                if item.get("type") == "tick":
                    latest_tick = item
                else:
                    non_ticks.append(item)

            for item in non_ticks:
                msg_type = item.get("type")
                if msg_type == "reset_done":
                    _state.status["scenario"] = item.get("scenario", _state.status["scenario"])
                    _state.status["seed"] = item.get("seed", _state.status["seed"])
                    _state.status["paused"] = False
                    _state.status["sim_time"] = 0.0
                    _state.status["preempted_junctions"] = []
                elif msg_type == "status":
                    for k in ("controller", "scenario", "seed", "speed", "paused", "sim_time", "preempted_junctions"):
                        if k in item:
                            _state.status[k] = item[k]
                _state.hub.broadcast(json.dumps(item), is_tick=False)

            if latest_tick is not None:
                _state.status["controller"] = latest_tick["controller"]
                _state.status["scenario"] = latest_tick.get("scenario", _state.status["scenario"])
                _state.status["seed"] = latest_tick.get("seed", _state.status["seed"])
                _state.status["speed"] = latest_tick.get("speed", _state.status["speed"])
                _state.status["paused"] = latest_tick.get("paused", _state.status["paused"])
                _state.status["sim_time"] = latest_tick["t"]
                _state.status["preempted_junctions"] = latest_tick.get("preempted_junctions", [])
                # Preserve strict Fixed Contract #5 tick schema + additive Turn T5 fields
                wire_tick = {
                    "type": "tick",
                    "t": latest_tick["t"],
                    "controller": latest_tick["controller"],
                    "vehicles": latest_tick["vehicles"],
                    "signals": latest_tick["signals"],
                    "kpis": latest_tick["kpis"],
                    "ambulance_routes": latest_tick.get("ambulance_routes", {}),
                    "preempted_junctions": latest_tick.get("preempted_junctions", []),
                }
                tick_json = json.dumps(wire_tick)
                _state.latest_tick_json = tick_json
                _state.hub.broadcast(tick_json, is_tick=True)
    except asyncio.CancelledError:
        pass


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Preload network geometry once so GET /network is instant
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
        "controller": _state.status["controller"],
        "scenario": _state.status["scenario"],
        "seed": _state.status["seed"],
        "speed": _state.status["speed"],
        "paused": _state.status["paused"],
        "sim_time": _state.status["sim_time"],
        "preempted_junctions": _state.status["preempted_junctions"],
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
