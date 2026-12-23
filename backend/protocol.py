"""WebSocket protocol definitions and command validation (Fixed Contract #5)."""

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

MIN_SPEED: float = 0.5
MAX_SPEED: float = 10.0


def checkpoint_exists() -> bool:
    return CHECKPOINT_PATH.exists()


def available_controllers() -> list[str]:
    if checkpoint_exists():
        return list(ALL_CONTROLLERS)
    return list(BASELINE_CONTROLLERS)


def build_error_message(message: str) -> dict[str, Any]:
    return {"type": "error", "message": str(message)}


def build_reset_done_message(scenario: str, seed: int) -> dict[str, Any]:
    return {"type": "reset_done", "scenario": scenario, "seed": int(seed)}


def parse_client_command(raw: str) -> tuple[dict[str, Any] | None, str | None]:
    """Parse and validate a client WebSocket JSON command.

    Returns ``(command_dict, None)`` on success or ``(None, error_message)``.
    """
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
        if not isinstance(val, str) or val not in ALL_CONTROLLERS:
            return None, f"Unknown controller '{val}'. Expected one of {ALL_CONTROLLERS}."
        if val in ("mappo", "mappo_preempt") and not checkpoint_exists():
            return None, f"Controller '{val}' requires checkpoint {CHECKPOINT_PATH.name} (not yet trained)."
        return {"cmd": "set_controller", "value": val}, None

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
