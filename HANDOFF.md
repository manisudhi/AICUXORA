# HANDOFF — AICUXORA (PS-03)

## Latest Completed Turn
- **Turn**: T6 (Person 1 — Simulation and QA)
- **Commit Message**: `[Phase 6 - Person 1] Final evaluation and demo launcher`
- **Next Turn**: **Project Complete (Final Turn T6 Done)**

---

## What Changed in Turn T6
1. Implemented full unseen test evaluation suite (`scripts/evaluate_all.py`):
   - Evaluates all **7** controllers (`fixed`, `actuated`, `maxpressure`, `ippo`, `ippo_coop`, `mappo`, `mappo_preempt`) across all **5** unseen test scenarios (`cars_light`, `mixed`, `rush_asymmetric`, `spillback_stress`, `ambulance_frequent`) and **5** unseen test seeds (`100..104`) at `1800 s` horizon (**175 runs total**).
   - Enforces `--time-to-teleport -1`, `bluelight=OFF`, zero retraining/tuning on test demand, identical `.rou.xml` demand verified by SHA-256 across every controller, zero dropped seeds, and explicit deadlocked/teleport run flagging.
   - Outputs `results/eval.csv` matching Fixed Contract #7 (`controller,scenario,seed,avg_passenger_wait,ambulance_delay,corridor_time,avg_queue,max_queue,throughput,backlog,teleports`) and `results/eval_summary.json`.
2. Implemented report & chart generator (`scripts/make_report.py`):
   - Generates `results/report.md` (overall and per-scenario mean ± std tables, honest limits, and explicit statement that PCU values and passenger weights in `env/config.py` are modeling assumptions) plus `results/eval_passenger_wait.png`, `results/eval_ambulance_metrics.png`, and `results/eval_queue_throughput.png`, alongside Turn T4's `results/learning_curves.png`.
3. Implemented one-command demo launcher (`run_demo.py`) & configurable proxy (`frontend/vite.config.ts`):
   - Checks Python 3.10–3.12, `sumo`/`libsumo`, required packages, Node 20+, network/checkpoint/replay artifacts, and `frontend/node_modules` (`--check` flag supported).
   - Starts `uvicorn backend.server:app` and Vite frontend (`npm run dev` with `VITE_BACKEND_URL`), waits for `/health` and `/` HTTP 200, opens browser, and cleanly shuts down process trees on `Ctrl+C` / `SIGINT` / `SIGTERM` / `SIGBREAK`.
4. Added Phase 6 verification (`scripts/smoke_phase6.py`) and updated `README.md` + `HANDOFF.md`:
   - Runs a short multi-controller evaluation into a temporary directory, verifies `make_report.py` outputs and schema, verifies `run_demo.py --check`, and cleans temporary files.

---

## Final Unseen Test Results (`results/eval.csv`, `175` Runs, `1800 s`, `--time-to-teleport -1`)

| Controller | PaxWait (s/pax) | AmbDelay (s/amb) | CorridorTime (s) | AvgQueue (veh) | MaxQueue (veh) | Throughput (veh) | Backlog (veh) | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Fixed-Time** | 94.20 ± 10.74 | 76.30 ± 12.11 | 153.24 ± 14.09 | 34.51 ± 14.19 | 66.1 ± 23.8 | 907.9 ± 306.2 | 0.04 ± 0.20 | 0.00 ± 0.00 |
| **Actuated** | 77.93 ± 4.94 | 65.20 ± 6.66 | 142.72 ± 8.46 | 25.54 ± 9.24 | 55.7 ± 15.8 | 918.8 ± 313.5 | 0.04 ± 0.20 | 0.00 ± 0.00 |
| **Max-Pressure** | 91.77 ± 56.24 | 59.94 ± 33.87 | 136.69 ± 31.82 | 46.33 ± 46.27 | 109.0 ± 125.5 | 860.0 ± 248.0 | 1.16 ± 3.86 | 0.04 ± 0.20 |
| **IPPO** | **55.35 ± 5.46** | 22.57 ± 6.16 | 100.74 ± 6.65 | **22.40 ± 8.80** | 45.6 ± 16.1 | **922.5 ± 315.8** | 0.04 ± 0.20 | 0.04 ± 0.20 |
| **IPPO-coop** | 56.28 ± 4.60 | 25.27 ± 5.38 | 103.43 ± 7.02 | 23.48 ± 9.05 | **45.2 ± 14.0** | 921.5 ± 315.9 | 0.04 ± 0.20 | 0.00 ± 0.00 |
| **MAPPO** | 62.04 ± 5.19 | 23.24 ± 5.98 | 101.49 ± 7.09 | 26.28 ± 9.45 | 51.6 ± 18.1 | 918.8 ± 315.7 | 0.04 ± 0.20 | 0.04 ± 0.20 |
| **MAPPO+Preempt** | 61.88 ± 6.28 | **11.19 ± 3.00** | **89.65 ± 4.74** | 26.26 ± 10.29 | 51.8 ± 19.2 | 917.4 ± 313.4 | 0.04 ± 0.20 | 0.00 ± 0.00 |

- **Exact Commands**:
  ```bash
  python scripts/evaluate_all.py --workers 12
  python scripts/make_report.py
  python scripts/smoke_phase6.py
  python run_demo.py --check
  python run_demo.py
  ```

---

## Honest Limits & Flagged Runs
- **Best overall passenger wait**: `IPPO` (`55.35 ± 5.46 s/pax`) beats `MAPPO` (`62.04 ± 5.19 s/pax`) at the 26,880-step training budget (`IPPO`'s compact local critic learns faster per sample and receives unmixed `-200` ambulance rewards).
- **Best emergency response**: `MAPPO+Preempt` (`11.19 ± 3.00 s` ambulance delay, `89.65 ± 4.74 s` corridor time) cuts ambulance delay roughly in half vs `MAPPO` (`23.24 s`), at a slight cross-street passenger wait cost under heavy stress (`spillback_stress`: `71.06 s` vs `MAPPO` `68.59 s`).
- **Where MARL loses to baselines**: On `cars_light` passenger wait, `ippo_coop` (`49.86 s`), `mappo` (`56.53 s`), and `mappo_preempt` (`54.45 s`) lose to `maxpressure` (`49.63 s`); only `ippo` (`47.38 s`) beats `maxpressure` there. Meanwhile `maxpressure` collapses on `spillback_stress` (`182.95 ± 48.22 s/pax`).
- **3 Deadlocked/Teleport Flagged Runs (retained, never dropped)**:
  - `maxpressure` / `spillback_stress` / seed `104`: `backlog=1`, `teleports=1`, `throughput=1039`
  - `ippo` / `spillback_stress` / seed `102`: `backlog=0`, `teleports=1`, `throughput=1386`
  - `mappo` / `spillback_stress` / seed `101`: `backlog=0`, `teleports=1`, `throughput=1291`
- **Scope & Assumptions**: Single RL training seed (`seed=0`), synthetic 2×3 left-hand grid without pedestrians, roadside parking, or sensor noise; PCU and passenger weights in `env/config.py` are modeling assumptions.

---

## Previous Turn: T5 (Person 3 — Backend and 3D)
1. Implemented CPU MARL inference controller (`marl/infer.py`, `MARLController`) with 100% parity vs `select_policy_actions`.
2. Implemented rule-based ambulance preemption (`baselines/preemption.py`, `PreemptionWrapper`) obeying yellow/all-red/`min_green` while overriding `max_green` via `env.set_preemption(jid, True/False)`.
3. Updated `backend/sim_process.py` and `backend/server.py` for live switching across all 5 modes (`fixed`, `actuated`, `maxpressure`, `mappo`, `mappo_preempt`), `/replay` endpoint, and ambulance corridor telemetry.
4. Recorded deterministic Fixed-Time vs MAPPO judge replay (`results/replay/comparison.json.gz`, `ambulance_frequent`, test `seed=100`, `300 s`).
5. Polished Three.js 3D viewer (`frontend/`): pulsing ambulance beacon/ring, cyan corridor route highlight, preemption HUD banner, rolling KPI History chart with switch markers, and synchronized Judge Replay view; verified via `scripts/smoke_phase5.py`.

---

## Previous Turns (Summary)
- **T4 (Person 2)**: Built `marl/` (PyTorch PPO/IPPO/IPPO-coop/MAPPO + `VecTrafficEnv`), `scripts/train.py`, `scripts/plot_curves.py`, `scripts/smoke_phase4.py`, checkpoints in `checkpoints/`, and `results/learning_curves.png`.
- **T3 (Person 3)**: Built FastAPI/WebSocket backend (`backend/`), Three.js 3D viewer (`frontend/`), `docs/ASSETS.md`, `docs/screenshots/`, and `scripts/smoke_phase3.py`.
- **T2 (Person 2)**: Built `env/` (`OBS_DIM=107`, `STATE_DIM=656`, timing/safety, unified `MetricsTracker`, reward terms/mixing, actuated TLS handoff), `baselines/` (tuned `fixed`, `actuated`, `maxpressure`), `scripts/run_baseline.py`, `scripts/tune_fixed_time.py`, `scripts/smoke_phase2.py`.
- **T1 (Person 1)**: Built repo scaffold, `docs/SPEC.md`, `scripts/sumo_setup.py`, `sumo_net/grid_2x3.net.xml`, `sumo_net/tls_phases.json`, 50 train/test demand files (`sumo_net/demand/`), and `scripts/smoke_phase1.py`.
