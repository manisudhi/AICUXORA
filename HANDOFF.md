# HANDOFF — AICUXORA (PS-03)

## Latest Completed Turn
- **Turn**: T2 (Person 2 — MARL and RL)
- **Commit Message (pending push)**: `[Phase 2 - Person 2] MARL environment and baselines`
- **Next Turn**: **T3 (Person 3 — Backend and 3D)**

---

## What Changed in Turn T2
1. Added `numpy==2.5.5` to `requirements.txt`.
2. Created `env/` package:
   - `env/__init__.py` — exports `TrafficEnv`, `OBS_DIM`, `STATE_DIM`, `JUNCTIONS`.
   - `env/config.py` — single source of truth for all timing, safety, PCU, observation, reward, baseline-tuning, and MARL defaults.
   - `env/metrics.py` — canonical `MetricsTracker` computing delay, queue, throughput, backlog, teleports, and ambulance metrics (including finished, active, and uninserted pending vehicles).
   - `env/observation.py` — fixed-size per-junction observation (`OBS_DIM=107`) and global state (`STATE_DIM=656`) builder spanning both `.240` stop-line pockets and upstream 2-lane edges.
   - `env/reward.py` — per-second reward accumulation across all 5 substeps (including yellow and all-red), separate term reporting in `info["reward_terms"]`, unmixed `info["local_rewards"]`, flow-weighted neighbor mixing (`beta=0.8`), and `"local"` / `"mixed"` / `"global"` modes.
   - `env/traffic_env.py` — synchronized 6-agent `TrafficEnv` with 5 s decision steps, 3 s yellow + 2 s all-red clearance, `min_green=10 s`, `max_green=60 s`, preemption override, `--time-to-teleport -1`, `--lateral-resolution 0.8`, bluelight off, SUMO native actuated TLS handoff, dynamic ambulance spawning, tick callback on every SUMO second, snapshot API, and idempotent `close()`.
3. Created `baselines/` package:
   - `baselines/__init__.py`, `baselines/base.py` (`BaseController` ABC).
   - `baselines/fixed_time.py` (`FixedTimeController`) + tuned `baselines/fixed_time_plan.json` (searched on **training demand only**).
   - `baselines/actuated.py` (`ActuatedController`) backed by SUMO's native `TRAFFICLIGHT_TYPE_ACTUATED` program (`programID="actuated"`) with identical 4 phases, `minDur=10 s`, `maxDur=60 s`, `3 s` yellow, `2 s` all-red.
   - `baselines/max_pressure.py` (`MaxPressureController`) using turn-weighted Varaiya upstream-minus-downstream PCU pressure per phase (`info["phase_pressure"]`, with an `obs`-only fallback).
4. Created scripts:
   - `scripts/tune_fixed_time.py` — grid-searches fixed-time splits and offsets on training demand (`mixed`, `rush_asymmetric`, seed `0`, `600 s`) and writes `baselines/fixed_time_plan.json`.
   - `scripts/run_baseline.py` — CLI to run `fixed`, `actuated`, or `maxpressure` on any scenario/seed and print `get_metrics()` JSON.
   - `scripts/smoke_phase2.py` — verifies obs/state shapes & finiteness, 3 s yellow + 2 s all-red via tick callback, `min_green`/`max_green` masks, zero conflicts, determinism, APIs, live `actuated -> maxpressure` switching, double-close safety, and all 3 baselines on all 5 scenarios.

---

## Exact Commands to Reproduce / Verify
```bash
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python scripts/smoke_phase1.py
python scripts/tune_fixed_time.py
python scripts/smoke_phase2.py
python scripts/run_baseline.py --controller maxpressure --scenario mixed --seed 0 --horizon 300
```

---

## Observation & Global State Layout
- **`OBS_DIM = 107`** (`float32`, roughly `[0, 1]`, no junction ID). Approach order is always `N, E, S, W`.
  - `[0..55]` — 4 approaches × 14 features:
    - `+0..2`: zone `0–25 m` (`pax_norm`, `pcu_occ`, `mean_speed/free_speed`; speed ratio `1.0` when empty)
    - `+3..5`: zone `25–75 m` (`pax_norm`, `pcu_occ`, `mean_speed/free_speed`)
    - `+6..8`: zone `75–150 m` (`pax_norm`, `pcu_occ`, `mean_speed/free_speed`)
    - `+9..10`: right-turn demand near stop line (`<= 60 m`, lane 2 pocket or next turn `r`): (`pax_norm`, `pcu_occ`)
    - `+11`: max wait time (`min(max_wait / 120, 1)`)
    - `+12`: ambulance flag (`0.0` or `1.0`)
    - `+13`: nearest ambulance ETA (`min(eta / 60, 1)`, `1.0` when none)
  - `[56..59]` — 4 downstream outgoing edge PCU occupancies (`N, E, S, W`)
  - `[60..63]` — current phase one-hot (`0=EW_tl, 1=NS_tl, 2=EW_r, 3=NS_r`)
  - `[64]` — `time_in_phase / max_green`
  - `[65]` — `min_green_remaining / min_green`
  - `[66]` — switchable flag (`1.0` if `time_in_phase >= min_green` else `0.0`)
  - `[67..74]` — 4 approaches × 2 geometry features (`total_approach_length / 300`, `pocket_lane_count / 4`)
  - `[75..106]` — 4 neighbor slots (`N, E, S, W`) × 8 features (all zeros when missing):
    - `[0..3]`: neighbor phase one-hot
    - `[4]`: neighbor `time_in_phase / max_green`
    - `[5]`: passenger units on incoming link from that neighbor (`norm / 200`)
    - `[6]`: nearest ambulance ETA on that link (`norm / 60`, `1.0` when none)
    - `[7]`: binary mask (`1.0` if neighbor exists else `0.0`)
- **`STATE_DIM = 656`** (`float32`):
  - `[0..641]`: concatenated observations in `J1..J6` order (`6 × 107`)
  - `[642..655]`: PCU occupancy of the 14 directed internal links between junctions (sorted alphabetically by `<src>_to_<dst>`).

---

## Reward Terms (`info["reward_terms"][j]`)
Computed every SUMO second (`dt = 1.0 s`) across all 5 substeps (including yellow and all-red), counting each vehicle on an incoming edge or inside a junction box once. All raw terms are divided by `REWARD_SCALE = 400.0` (unclipped, so ambulance signal is preserved):
- `delay`: `-sum(passengers * clip(1 - speed/free_speed, 0, 1) * dt)` for non-ambulance vehicles
- `ambulance_delay`: `-200.0 * clip(1 - speed/free_speed, 0, 1) * dt`
- `ambulance_progress`: `+10.0 * clamp(prev_eta - curr_eta, 0, 2)` when approaching next junction
- `box_block`: `-25.0 * dt` per vehicle halted (`speed < 0.1 m/s`) inside `:<jid>_*`
- `spillback`: `-30.0 * dt` per green link whose outgoing edge occupancy `>= 0.85`
- `backlog`: `-5.0 * dt` per pending uninserted vehicle whose entry edge feeds `j`
- `starvation`: `-10.0 * ((wait - 90) / 30)^2 * dt` for vehicles waiting `> 90 s`
- `switch_cost`: `-5.0` per phase switch initiated on the step
- `local_reward`: sum of scaled terms for junction `j` (also exported in `info["local_rewards"][j]` for IPPO)
- `mixed_reward`: `r_j + beta * weighted_mean(r_nbr)` with `beta = 0.8` weighted by total passenger flow on connecting links (uniform over existing neighbors if flow is 0). Mode `"global"` returns mean of all 6 local rewards.

Observed reward range on `mixed` (seed 0, 300 s, max-pressure): mixed `[-3.100, 0.000]` (median `-0.427`), local `[-2.711, 0.000]` (median `-0.157`).

PCU modeling assumptions (`env/config.py`): `two_wheeler=0.5`, `auto_rickshaw=1.2`, `car=1.0`, `bus=3.0`, `ambulance=1.0`. Passenger counts are read from SUMO `vType` params (`1.2, 2.5, 2.0, 40.0, 1.0`).

---

## Metric Definitions (`env.get_metrics()`)
Used identically by the live demo and offline CSV evaluation. Includes finished, active (unfinished), and pending (uninserted) vehicles so gridlock cannot artificially lower delay.
- `avg_passenger_wait` (`s / passenger`): passenger-weighted mean time lost (`clip(1 - speed/free_speed, 0, 1) * dt`; `1.0 * dt` while pending).
- `ambulance_delay` (`s / ambulance`): mean time lost across all ambulances seen (finished, active, pending).
- `corridor_time` (`s`): mean travel time (`arrival_or_now - depart`) across all ambulances seen.
- `avg_queue` (`vehicles`): mean count of halted vehicles (`speed < 0.1 m/s`) per simulation second.
- `max_queue` (`vehicles`): peak halted vehicle count observed.
- `queue` (`vehicles`): current halted vehicle count.
- `throughput` (`vehicles`): cumulative arrived vehicles.
- `backlog` (`vehicles`): current pending uninserted vehicles.
- `teleports` (`vehicles`): cumulative teleported vehicles (`0` expected under normal flow; `--time-to-teleport -1`).

---

## Environment APIs & Usage Example (for Person 3 — Turn T3)
- `TrafficEnv(scenario="mixed", seed=0, gui=False, horizon=1800, split="train", reward_mode="mixed", beta=0.8)`
  - Set `horizon=None` for continuous live demo (`done` stays `False`).
- `env.set_tick_callback(fn)` — `fn(env)` fires after every 1 s SUMO step, including yellow, all-red, and actuated steps.
- `env.snapshot()` -> `{"t": float, "vehicles": [{"id","type","x","y","angle","length"}], "signals": {J: {"phase": int, "state": str}}}`. `x, y` are SUMO front-bumper coords; `angle` is SUMO degrees (`0 = north`, clockwise).
- `env.get_metrics()` -> canonical 9-key KPI dict above.
- `env.spawn_ambulance(route=None) -> str` — spawns immediately on a seeded entry-to-exit route when `route is None`.
- `info["ambulances"]` -> list of `{"id", "next_junction", "approach", "movement", "eta"}`.
- `env.set_preemption(junction, active)` — holds current phase valid past `max_green` (yellow, all-red, and `min_green` still apply).
- `env.set_sumo_actuated(enabled: bool)` — hands TLS control to SUMO's actuated program or reclaims manual control mid-run.
- `env.close()` — idempotent; safe to call twice. `env.reset()` works repeatedly.

```python
from env.traffic_env import TrafficEnv
from baselines.max_pressure import MaxPressureController
from baselines.actuated import ActuatedController

env = TrafficEnv(scenario="mixed", seed=0, horizon=None, split="train")
env.set_tick_callback(lambda e: print(e.snapshot()["t"], e.get_metrics()["queue"]))
obs, info = env.reset()

# Hand control to SUMO actuated, then switch live to MaxPressure
env.set_sumo_actuated(True)
act = ActuatedController(); act.reset()
obs, _, _, info = env.step(act.act(obs, info))

env.set_sumo_actuated(False)
mp = MaxPressureController(); mp.reset()
amb_id = env.spawn_ambulance()
env.set_preemption("J1", True)
obs, rewards, done, info = env.step(mp.act(obs, info))
env.close()
```

---

## Tuned Fixed-Time Plan (`baselines/fixed_time_plan.json`)
Tuned on **training demand only** (`mixed`, `rush_asymmetric`, seed `0`, `600 s`):
- `green_durations`: `[25, 20, 10, 10]` (phases `0, 1, 2, 3`)
- `offsets`: `{"J1": 0, "J2": 20, "J3": 40, "J4": 10, "J5": 30, "J6": 50}`
- `mean_avg_passenger_wait`: `83.0167 s` (down from `91.725 s` at zero offset)

---

## Phase 2 Baseline Results (`scripts/smoke_phase2.py`, train seed=0, horizon=300 s)
| Scenario | Controller | PaxWait (s) | AmbDelay (s) | CorrTime (s) | AvgQ | MaxQ | Thru | Back | Tele |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cars_light | fixed | 65.80 | 144.57 | 253.35 | 11.36 | 25 | 31 | 0 | 0 |
| cars_light | actuated | 69.93 | 102.45 | 210.35 | 9.33 | 22 | 36 | 0 | 0 |
| cars_light | maxpressure | 35.05 | 196.56 | 285.35 | 6.57 | 14 | 42 | 0 | 0 |
| mixed | fixed | 56.25 | 0.00 | 0.00 | 20.96 | 48 | 64 | 0 | 0 |
| mixed | actuated | 58.26 | 0.00 | 0.00 | 18.93 | 53 | 81 | 0 | 0 |
| mixed | maxpressure | 47.48 | 0.00 | 0.00 | 16.76 | 43 | 79 | 0 | 0 |
| rush_asymmetric | fixed | 65.91 | 81.18 | 145.74 | 26.17 | 59 | 84 | 0 | 0 |
| rush_asymmetric | actuated | 55.40 | 112.01 | 187.24 | 22.27 | 55 | 92 | 0 | 0 |
| rush_asymmetric | maxpressure | 45.17 | 91.52 | 163.74 | 24.29 | 59 | 81 | 0 | 0 |
| spillback_stress | fixed | 80.97 | 61.26 | 126.72 | 37.74 | 74 | 114 | 0 | 0 |
| spillback_stress | actuated | 68.97 | 59.96 | 123.27 | 30.94 | 68 | 130 | 0 | 0 |
| spillback_stress | maxpressure | 59.48 | 37.41 | 109.16 | 29.30 | 59 | 126 | 0 | 0 |
| ambulance_frequent | fixed | 73.68 | 67.03 | 136.27 | 27.81 | 55 | 91 | 0 | 0 |
| ambulance_frequent | actuated | 64.88 | 66.07 | 135.61 | 22.07 | 58 | 109 | 0 | 0 |
| ambulance_frequent | maxpressure | 57.10 | 36.80 | 111.94 | 20.37 | 40 | 100 | 0 | 0 |

*(Note: `mixed` seed `0` has no ambulances departing within the first `300 s`, so `AmbDelay` and `CorrTime` are `0.00`.)*

---

## Known Problems / Notes for Person 3 (Turn T3)
- **Actuated TLS live switching**: When activating `ActuatedController`, check `getattr(controller, "uses_sumo_actuated", False)` and call `env.set_sumo_actuated(True)`. When switching away from actuated to any other controller, call `env.set_sumo_actuated(False)`. The tick callback continues firing every 1 s in both modes.
- **`libsumo` constructor note (fixed in `env/traffic_env.py`)**: `libsumo.trafficlight.Phase` requires positional args `(duration, state, minDur, maxDur)` and `libsumo.constants.TRAFFICLIGHT_TYPE_ACTUATED`. Setting `duration = MIN_GREEN` (`10.0`) ensures empty approaches gap out at `minDur` instead of idling at a fixed default green.
- **No known failures**: `smoke_phase1.py` and `smoke_phase2.py` both passed cleanly with 0 conflicts, 0 teleports, and 0 backlog.
- **`Warning: Could not set locale to 'C'.`**: Harmless macOS locale warning emitted by libsumo; does not affect simulation results.
