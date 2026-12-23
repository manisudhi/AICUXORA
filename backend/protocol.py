from __future__ import annotations

import json
from typing import Any

from env.config import ALL_SCENARIOS, ROOT

ALL_CONTROLLERS: tuple[str, ...] = (
    "fixed",
    "actuated",
    "maxpressure",
    "mappo",
    "mappo_preempt",
)
BASELINE_CONTROLLERS: tuple[str, ...] = ("fixed", "actuated", "maxpressure")
CHECKPOINT_PATH = ROOT / "checkpoints" / "mappo_best.pt"

ACTIVE_CONTROLLER_MAP: dict[str, str] = {
    "fixed": "fixed_time",
    "actuated": "actuated",
    "maxpressure": "max_pressure",
    "mappo": "mappo",
    "mappo_preempt": "mappo_preempt",
}

CONTROLLER_ALIASES: dict[str, str] = {
    "fixed": "fixed",
    "fixed_time": "fixed",
    "actuated": "actuated",
    "maxpressure": "maxpressure",
    "max_pressure": "maxpressure",
    "mappo": "mappo",
    "mappo_preempt": "mappo_preempt",
}

MIN_SPEED: float = 0.5
MAX_SPEED: float = 10.0


def to_active_controller(controller_name: str) -> str:
    return ACTIVE_CONTROLLER_MAP.get(controller_name, controller_name)


def checkpoint_exists() -> bool:
    return CHECKPOINT_PATH.exists()


def available_controllers() -> list[str]:
    if checkpoint_exists():
        return list(ALL_CONTROLLERS)
    return list(BASELINE_CONTROLLERS)


def build_error_message(message: str) -> dict[str, Any]:
    return {"type": "error", "message": str(message)}


def build_controller_ack_message(control_epoch: int, controller: str) -> dict[str, Any]:
    return {
        "type": "controller_ack",
        "control_epoch": int(control_epoch),
        "controller": controller,
        "active_controller": to_active_controller(controller),
        "preemption_enabled": controller == "mappo_preempt",
        "preempted_junctions": [],
    }


def build_reset_done_message(
    scenario: str,
    seed: int,
    control_epoch: int = 1,
    controller: str = "fixed",
) -> dict[str, Any]:
    return {
        "type": "reset_done",
        "scenario": scenario,
        "seed": int(seed),
        "control_epoch": int(control_epoch),
        "controller": controller,
        "active_controller": to_active_controller(controller),
        "preemption_enabled": controller == "mappo_preempt",
        "preempted_junctions": [],
    }


def parse_client_command(raw: str) -> tuple[dict[str, Any] | None, str | None]:
    try:
        data = json.loads(raw)
    except Exception:
        return None, "Invalid JSON payload."

    if not isinstance(data, dict):
        return None, "Command payload must be a JSON object."

    cmd = data.get("cmd")
    if not isinstance(cmd, str) or not cmd:
        return None, "Missing or invalid 'cmd' field."

    if cmd == "set_controller":
        val = data.get("value")
        if not isinstance(val, str) or val not in CONTROLLER_ALIASES:
            return None, f"Unknown controller '{val}'. Expected one of {ALL_CONTROLLERS}."
        canonical = CONTROLLER_ALIASES[val]
        if canonical in ("mappo", "mappo_preempt") and not checkpoint_exists():
            return None, f"Controller '{canonical}' requires checkpoint {CHECKPOINT_PATH.name}."
        return {"cmd": "set_controller", "value": canonical}, None

    if cmd == "spawn_ambulance":
        return {"cmd": "spawn_ambulance"}, None

    if cmd == "reset":
        scenario = data.get("scenario", "peak")
        seed = data.get("seed", 0)
        if not isinstance(scenario, str) or scenario not in ALL_SCENARIOS:
            return None, f"Unknown scenario '{scenario}'. Expected one of {ALL_SCENARIOS}."
        if isinstance(seed, bool) or not isinstance(seed, int):
            try:
                seed = int(seed)
            except (TypeError, ValueError):
                return None, f"Invalid seed '{seed}'."
        if seed < 0:
            return None, "Seed must be non-negative."
        return {"cmd": "reset", "scenario": scenario, "seed": seed}, None

    if cmd == "set_speed":
        val = data.get("value")
        if isinstance(val, bool):
            return None, "Speed value must be a number."
        try:
            speed = float(val)
        except (TypeError, ValueError):
            return None, f"Invalid speed value '{val}'."
        if not (MIN_SPEED <= speed <= MAX_SPEED):
            return None, f"Speed must be between {MIN_SPEED} and {MAX_SPEED}."
        return {"cmd": "set_speed", "value": speed}, None

    if cmd == "pause":
        val = data.get("value")
        if not isinstance(val, bool):
            return None, "Pause 'value' must be a boolean."
        return {"cmd": "pause", "value": val}, None

    return None, f"Unsupported command '{cmd}'."
