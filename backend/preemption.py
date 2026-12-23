from __future__ import annotations

from typing import Any

from baselines.base import BaseController
from env.config import JUNCTIONS, MAX_GREEN, NUM_PHASES


def movement_to_phase(approach: str, movement: str) -> int:
    if approach in ("E", "W"):
        return 2 if movement == "right" else 0
    if approach in ("N", "S"):
        return 3 if movement == "right" else 1
    raise ValueError(f"Unknown approach '{approach}'.")


class AmbulanceTracker:
    def __init__(
        self,
        stall_speed_threshold: float = 0.5,
        min_progress_m: float = 2.0,
        stall_timeout_sec: float = 10.0,
        cooldown_sec: float = 12.0,
    ) -> None:
        self.stall_speed_threshold = float(stall_speed_threshold)
        self.min_progress_m = float(min_progress_m)
        self.stall_timeout_sec = float(stall_timeout_sec)
        self.cooldown_sec = float(cooldown_sec)
        self._first_seen: dict[str, float] = {}
        self._wait_acc: dict[str, float] = {}
        self._last_t: float | None = None
        self._progress: dict[tuple[str, str], dict[str, Any]] = {}
        self._last_telemetry: list[dict[str, Any]] = []

    def reset(self) -> None:
        self._first_seen.clear()
        self._wait_acc.clear()
        self._last_t = None
        self._progress.clear()
        self._last_telemetry.clear()

    def update_from_env(
        self,
        env: Any | None,
        sim_time: float,
        ambulances_info: list[dict[str, Any]],
        preempted_amb_ids: set[str] | None = None,
    ) -> tuple[list[dict[str, Any]], dict[tuple[str, str], bool], dict[str, float]]:
        preempted_ids = preempted_amb_ids or set()
        dt = 0.0 if self._last_t is None else max(0.0, sim_time - self._last_t)
        self._last_t = sim_time

        info_by_id: dict[str, dict[str, Any]] = {
            str(a["id"]): a for a in ambulances_info if a.get("id")
        }
        active_rows: dict[str, dict[str, Any]] = {}
        traci = getattr(env, "_traci", None) if env is not None else None
        edge_map = getattr(env, "_edge_to_approach", {}) if env is not None else {}

        if traci is not None:
            try:
                for vid in traci.vehicle.getIDList():
                    if traci.vehicle.getTypeID(vid) != "ambulance":
                        continue
                    edge_id = str(traci.vehicle.getRoadID(vid))
                    lane_id = str(traci.vehicle.getLaneID(vid))
                    speed = float(traci.vehicle.getSpeed(vid))
                    lane_pos = float(traci.vehicle.getLanePosition(vid))
                    active_rows[vid] = {
                        "id": vid,
                        "edge_id": edge_id,
                        "lane_id": lane_id,
                        "speed": speed,
                        "lane_pos": lane_pos,
                    }
            except Exception:
                active_rows.clear()

        for vid, ainfo in info_by_id.items():
            if vid not in active_rows:
                active_rows[vid] = {
                    "id": vid,
                    "edge_id": "",
                    "lane_id": "",
                    "speed": 0.0,
                    "lane_pos": 0.0,
                }

        active_ids = set(active_rows.keys())
        for stale_vid in list(self._first_seen.keys()):
            if stale_vid not in active_ids:
                self._first_seen.pop(stale_vid, None)
                self._wait_acc.pop(stale_vid, None)
        for key in list(self._progress.keys()):
            if key[0] not in active_ids:
                self._progress.pop(key, None)

        stalled_pairs: dict[tuple[str, str], bool] = {}
        telemetry: list[dict[str, Any]] = []
        wait_by_id: dict[str, float] = {}

        for vid in sorted(active_rows.keys()):
            row = active_rows[vid]
            if vid not in self._first_seen:
                self._first_seen[vid] = sim_time
                self._wait_acc[vid] = 0.0
            speed = float(row["speed"])
            if dt > 0.0 and speed < self.stall_speed_threshold:
                self._wait_acc[vid] = self._wait_acc.get(vid, 0.0) + dt
            wait_sec = round(float(self._wait_acc.get(vid, 0.0)), 1)
            travel_sec = round(max(0.0, sim_time - self._first_seen[vid]), 1)
            wait_by_id[vid] = wait_sec

            ainfo = info_by_id.get(vid)
            is_stalled_any = False
            if ainfo is not None:
                jid = str(ainfo.get("next_junction", ""))
                dist = float(ainfo.get("eta", 99.0)) * 10.0
                mapped = edge_map.get(row["edge_id"])
                if mapped is not None:
                    _, _, is_pocket, p_len, m_len = mapped
                    lane_pos = float(row["lane_pos"])
                    dist = (
                        max(0.0, p_len - lane_pos)
                        if is_pocket
                        else max(0.0, p_len + (m_len - lane_pos))
                    )
                key = (vid, jid)
                rec = self._progress.get(key)
                if rec is None:
                    self._progress[key] = {
                        "best_dist": dist,
                        "last_progress_t": sim_time,
                        "stalled_until": -1.0,
                    }
                else:
                    if (
                        speed >= self.stall_speed_threshold
                        or dist <= float(rec["best_dist"]) - self.min_progress_m
                    ):
                        rec["best_dist"] = min(float(rec["best_dist"]), dist)
                        rec["last_progress_t"] = sim_time
                        rec["stalled_until"] = -1.0
                    elif sim_time < float(rec["stalled_until"]):
                        is_stalled_any = True
                    elif sim_time - float(rec["last_progress_t"]) >= self.stall_timeout_sec:
                        rec["stalled_until"] = sim_time + self.cooldown_sec
                        rec["last_progress_t"] = sim_time
                        is_stalled_any = True
                    stalled_pairs[key] = is_stalled_any

            is_preempted = vid in preempted_ids
            if is_stalled_any:
                status = "stalled"
            elif is_preempted:
                status = "preempted"
            elif speed < self.stall_speed_threshold:
                status = "queued"
            else:
                status = "moving"

            telemetry.append(
                {
                    "id": vid,
                    "edge_id": row["edge_id"],
                    "lane_id": row["lane_id"],
                    "speed": round(speed, 2),
                    "wait_sec": wait_sec,
                    "travel_sec": travel_sec,
                    "is_preempted": is_preempted,
                    "is_stalled": is_stalled_any,
                    "status": status,
                }
            )

        self._last_telemetry = telemetry
        return telemetry, stalled_pairs, wait_by_id

    @property
    def telemetry(self) -> list[dict[str, Any]]:
        return list(self._last_telemetry)


class LivePreemptionWrapper(BaseController):
    def __init__(
        self,
        inner: BaseController,
        env: Any | None = None,
        eta_threshold: float = 15.0,
        max_hold_sec: float = 30.0,
        stall_timeout_sec: float = 10.0,
        cooldown_sec: float = 12.0,
        spillback_occ_threshold: float = 0.85,
        stall_speed_threshold: float = 0.5,
        min_progress_m: float = 2.0,
        name: str | None = None,
    ) -> None:
        if getattr(inner, "uses_sumo_actuated", False):
            raise ValueError(
                "LivePreemptionWrapper cannot wrap ActuatedController."
            )
        self.inner = inner
        self.env = env
        self.eta_threshold = float(eta_threshold)
        self.max_hold_sec = float(max_hold_sec)
        self.stall_timeout_sec = float(stall_timeout_sec)
        self.cooldown_sec = float(cooldown_sec)
        self.spillback_occ_threshold = float(spillback_occ_threshold)
        self.name = name or f"{getattr(inner, 'name', 'policy')}_preempt"
        self.uses_sumo_actuated = False
        self.tracker = AmbulanceTracker(
            stall_speed_threshold=stall_speed_threshold,
            min_progress_m=min_progress_m,
            stall_timeout_sec=stall_timeout_sec,
            cooldown_sec=cooldown_sec,
        )
        self._active_locks: dict[str, dict[str, Any]] = {}
        self._cooldown_until: dict[str, float] = {j: -1.0 for j in JUNCTIONS}
        self._last_sim_time: float = 0.0
        self.stall_releases: int = 0
        self.max_hold_releases: int = 0
        self.spillback_releases: int = 0
        self.cleared_releases: int = 0
        self.total_junction_steps: int = 0
        self.preempted_junction_steps: int = 0

    def bind_env(self, env: Any | None) -> None:
        self.env = env

    @property
    def active_junctions(self) -> list[str]:
        return sorted(self._active_locks.keys())

    @property
    def preempted_junctions_details(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for jid in sorted(self._active_locks.keys()):
            lk = self._active_locks[jid]
            elapsed = max(0.0, self._last_sim_time - float(lk["start_t"]))
            out.append(
                {
                    "junction_id": jid,
                    "phase_id": int(lk["phase_id"]),
                    "target_amb_id": str(lk["target_amb_id"]),
                    "hold_elapsed_sec": round(elapsed, 1),
                    "reason": str(lk.get("reason", "approaching")),
                }
            )
        return out

    @property
    def ambulance_telemetry(self) -> list[dict[str, Any]]:
        return self.tracker.telemetry

    def reset_preemption_state(self) -> None:
        if self.env is not None:
            for jid in JUNCTIONS:
                self.env.set_preemption(jid, False)
        self._active_locks.clear()
        self._cooldown_until = {j: -1.0 for j in JUNCTIONS}
        self._last_sim_time = 0.0
        self.tracker.reset()

    def release_all(self) -> None:
        self.reset_preemption_state()

    def reset(self) -> None:
        self.inner.reset()
        self.reset_preemption_state()
        self.stall_releases = 0
        self.max_hold_releases = 0
        self.spillback_releases = 0
        self.cleared_releases = 0
        self.total_junction_steps = 0
        self.preempted_junction_steps = 0

    def _is_downstream_blocked(
        self,
        jid: str,
        amb: dict[str, Any],
        desired_phase: int,
        outgoing_occ: dict[str, float],
    ) -> bool:
        if self.env is None or not outgoing_occ:
            return False
        vid = str(amb.get("id", ""))
        traci = getattr(self.env, "_traci", None)
        if traci is not None and vid:
            try:
                route = traci.vehicle.getRoute(vid)
                r_idx = int(traci.vehicle.getRouteIndex(vid))
                if 0 <= r_idx < len(route) - 1:
                    nxt = route[r_idx + 1]
                    nxt_base = nxt[:-4] if nxt.endswith(".240") else nxt
                    if nxt_base in outgoing_occ:
                        return float(outgoing_occ[nxt_base]) >= self.spillback_occ_threshold
            except Exception:
                pass
        phase_links = getattr(self.env, "_phase_links", {}).get(jid, {}).get(desired_phase, [])
        if not phase_links:
            return False
        occs = [float(outgoing_occ.get(out_e, 0.0)) for _, out_e, _ in phase_links]
        if not occs:
            return False
        return (sum(occs) / len(occs)) >= self.spillback_occ_threshold

    def act(self, obs: dict[str, Any], info: dict[str, Any]) -> dict[str, int]:
        sim_time = float(info.get("t", 0.0))
        self._last_sim_time = sim_time
        ambulances = info.get("ambulances", [])
        masks = info.get("action_mask", {})
        cur_phases = info.get("current_phase", {})
        time_in_phase = info.get("time_in_phase", {})
        outgoing_occ = info.get("outgoing_occ", {})

        _, stalled_pairs, wait_by_id = self.tracker.update_from_env(
            self.env,
            sim_time,
            ambulances,
            set(),
        )

        by_junction: dict[str, list[dict[str, Any]]] = {j: [] for j in JUNCTIONS}
        for amb in ambulances:
            jid = amb.get("next_junction")
            eta = float(amb.get("eta", float("inf")))
            if jid in by_junction and eta <= self.eta_threshold:
                by_junction[str(jid)].append(amb)

        adjusted_masks: dict[str, list[bool]] = {
            jid: list(masks.get(jid, [True] * NUM_PHASES)) for jid in JUNCTIONS
        }
        new_locks: dict[str, dict[str, Any]] = {}

        for jid in JUNCTIONS:
            cur = int(cur_phases.get(jid, 0))
            t_in = float(time_in_phase.get(jid, 0.0))
            prev_lock = self._active_locks.get(jid)
            cands = by_junction[jid]
            cand_by_id = {str(a.get("id", "")): a for a in cands}

            force_release_reason: str | None = None
            if prev_lock is not None:
                prev_vid = str(prev_lock["target_amb_id"])
                prev_amb = cand_by_id.get(prev_vid)
                hold_elapsed = sim_time - float(prev_lock["start_t"])
                if prev_amb is None:
                    force_release_reason = "cleared"
                    self.cleared_releases += 1
                elif stalled_pairs.get((prev_vid, jid), False):
                    force_release_reason = "stall_escape"
                    self.stall_releases += 1
                elif hold_elapsed >= self.max_hold_sec:
                    force_release_reason = "max_hold"
                    self.max_hold_releases += 1
                else:
                    desired_prev = movement_to_phase(
                        str(prev_amb["approach"]), str(prev_amb["movement"])
                    )
                    if self._is_downstream_blocked(jid, prev_amb, desired_prev, outgoing_occ):
                        force_release_reason = "spillback"
                        self.spillback_releases += 1

            if force_release_reason is not None:
                self._cooldown_until[jid] = sim_time + self.cooldown_sec
                if self.env is not None:
                    self.env.set_preemption(jid, False)
                    if t_in >= float(MAX_GREEN):
                        adjusted_masks[jid] = [i != cur for i in range(NUM_PHASES)]
                continue

            if sim_time < self._cooldown_until.get(jid, -1.0):
                if self.env is not None:
                    self.env.set_preemption(jid, False)
                continue

            best_cand: dict[str, Any] | None = None
            best_phase = 0
            best_score = float("inf")
            prev_vid = str(prev_lock["target_amb_id"]) if prev_lock is not None else ""

            for amb in cands:
                vid = str(amb.get("id", ""))
                if stalled_pairs.get((vid, jid), False):
                    continue
                desired = movement_to_phase(str(amb["approach"]), str(amb["movement"]))
                if self._is_downstream_blocked(jid, amb, desired, outgoing_occ):
                    continue
                eta = float(amb.get("eta", 99.0))
                wait_bonus = 0.45 * float(wait_by_id.get(vid, 0.0))
                sticky = 1.5 if vid == prev_vid else 0.0
                score = eta - wait_bonus - sticky
                if score < best_score:
                    best_score = score
                    best_cand = amb
                    best_phase = desired

            if best_cand is not None:
                winner_id = str(best_cand.get("id", ""))
                start_t = (
                    float(prev_lock["start_t"])
                    if prev_lock is not None and str(prev_lock["target_amb_id"]) == winner_id
                    else sim_time
                )
                reason = "held_priority" if len(cands) > 1 else "approaching"
                new_locks[jid] = {
                    "junction_id": jid,
                    "phase_id": best_phase,
                    "target_amb_id": winner_id,
                    "start_t": start_t,
                    "eta": float(best_cand.get("eta", 0.0)),
                    "reason": reason,
                }
                if self.env is not None:
                    self.env.set_preemption(jid, True)
                    if t_in >= float(MAX_GREEN):
                        adjusted_masks[jid] = [True] * NUM_PHASES
            else:
                if prev_lock is not None and self.env is not None:
                    self.env.set_preemption(jid, False)
                    if t_in >= float(MAX_GREEN):
                        adjusted_masks[jid] = [i != cur for i in range(NUM_PHASES)]

        self._active_locks = new_locks
        preempted_amb_ids = {str(v["target_amb_id"]) for v in new_locks.values()}
        self.tracker.update_from_env(self.env, sim_time, ambulances, preempted_amb_ids)

        self.total_junction_steps += len(JUNCTIONS)
        self.preempted_junction_steps += len(new_locks)

        adjusted_info = dict(info)
        adjusted_info["action_mask"] = adjusted_masks
        actions = dict(self.inner.act(obs, adjusted_info))

        for jid, lk in new_locks.items():
            desired = int(lk["phase_id"])
            mask = adjusted_masks[jid]
            cur = int(cur_phases.get(jid, 0))
            if mask[desired]:
                actions[jid] = desired
            elif mask[cur]:
                actions[jid] = cur
            else:
                actions[jid] = mask.index(True)

        return actions
