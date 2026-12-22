"""CPU inference controller for trained MAPPO/IPPO checkpoints (Phase 5)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import torch

from baselines.base import BaseController
from env.config import JUNCTIONS, NUM_PHASES, OBS_DIM, ROOT
from marl.model import load_policy_checkpoint, select_policy_actions


class MARLController(BaseController):
    """Loads any MAPPO/IPPO actor checkpoint on CPU for deterministic evaluation/demo."""

    def __init__(
        self,
        checkpoint_path: str | Path = ROOT / "checkpoints" / "mappo_best.pt",
        name: str = "mappo",
    ) -> None:
        self.name = name
        self.checkpoint_path = Path(checkpoint_path)
        if not self.checkpoint_path.exists():
            raise FileNotFoundError(f"Checkpoint not found: {self.checkpoint_path}")

        ckpt = torch.load(self.checkpoint_path, map_location="cpu", weights_only=True)
        saved_obs_dim = int(ckpt["obs_dim"])
        if saved_obs_dim != OBS_DIM:
            raise ValueError(
                f"Checkpoint obs_dim ({saved_obs_dim}) does not match environment OBS_DIM ({OBS_DIM})."
            )

        cfg = ckpt.get("config", {})
        num_actions = int(cfg.get("num_actions", NUM_PHASES))
        if num_actions != NUM_PHASES:
            raise ValueError(
                f"Checkpoint num_actions ({num_actions}) does not match NUM_PHASES ({NUM_PHASES})."
            )

        self.actor, self.obs_norm, self.meta = load_policy_checkpoint(
            self.checkpoint_path, device="cpu"
        )

    def reset(self) -> None:
        return None

    def act(self, obs: dict[str, Any], info: dict[str, Any]) -> dict[str, int]:
        masks = info.get("action_mask", {})
        validated_masks: dict[str, list[bool]] = {}
        for jid in JUNCTIONS:
            vec = np.asarray(obs[jid], dtype=np.float32)
            if vec.shape != (OBS_DIM,):
                raise ValueError(
                    f"Observation shape mismatch for {jid}: expected ({OBS_DIM},), got {vec.shape}."
                )
            validated_masks[jid] = list(masks.get(jid, [True] * NUM_PHASES))
        return select_policy_actions(
            self.actor,
            self.obs_norm,
            obs,
            validated_masks,
            device="cpu",
            deterministic=True,
        )


# Alias for external callers
RLController = MARLController
