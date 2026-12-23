# HANDOFF — AICUXORA (PS-03)

## Latest Completed Turn
- **Turn**: City & 3D Upgrade (Stages 1–7, Asset Protocol)
- **Commit Message**: `[Upgrade] Curved Indian city, GLB assets and peak traffic`
- **Next Turn**: **Project Complete (Curved Indian City + GLB Assets + Peak Traffic Verified)**

---

## What Changed in the City & 3D Upgrade
1. **Curved Indian SUMO Network (`scripts/build_network.py`, `sumo_net/grid_2x3.net.xml`)**:
   - Staggered `J1..J6` positions (max `<= 22 m`, preserving `J4.x < J1.x` and all junction/phase/TLS contracts) and added organic S-curve & sweeping boundary road shapes with `78 m` cardinal straight leads before every stop line.
   - Verified all edge lengths stay within `4.51% <= 5%` of original straight lengths (`results/stage1_upgrade_ref.json` vs `results/baseline_upgrade_ref.json`: `+0.00%` baseline pax wait & throughput delta).
2. **Downloaded & Optimized CC0 Asset Library (`frontend/public/`, `docs/ASSETS.md`)**:
   - `24.33 MB / 80 MB` budget total: `22` CC0 GLBs (`7` vehicle GLBs in `frontend/public/models/vehicles/`, `9` street prop/tree GLBs in `frontend/public/models/props/`, `6` Indian building/landmark GLBs in `frontend/public/models/buildings/`), `5` Poly Haven 1K PBR texture sets (`15` `.jpg` maps in `frontend/public/textures/`), and `1` 1K sky HDRI (`frontend/public/hdri/belfast_sunset_puresky_1k.hdr`).
3. **Curved PBR Roads, Streetscape & Buildings (`frontend/src/scene/roadGeometry.ts`, `glbUtils.ts`, `cityProps.ts`, `city.ts`)**:
   - Built mitred PBR asphalt ribbons following `.net.xml` polylines, brick footpaths, black/yellow kerbs, black/white medians with planters, plazas, compounds, and parks.
   - Built curve-following modular Indian facades with shop shutters/awnings, canvas English + regional-script signboards, Sintex rooftop tanks, `J1..J6` landmarks, banyan/neem/palm trees, streetlamps, utility poles + sagging wires, parked two-wheelers, and pedestrians.
4. **GLB Vehicles & Riders (`frontend/src/scene/vehicles.ts`)**:
   - Instanced normalized GLB meshes for `two_wheeler` (with attached jacket-tinted rider), `auto_rickshaw`, 3 persistent `car` styles (`car_hatchback`, `car_sedan`, `car_suv`), `bus`, and `ambulance` with soft contact shadows, brake lights, and flashing red/blue ambulance lightbar pods + corridor halo.
5. **Lighting, Peak Rush-Hour Default & Viewer Polish (`frontend/src/main.ts`, `ui/replayView.ts`, `backend/`, `env/`, `scripts/make_demand.py`)**:
   - Added CC0 HDRI PMREM ambient reflections, warm late-afternoon `DirectionalLight` camera-following soft shadows, exponential atmospheric haze, `THREE.DefaultLoadingManager` loading progress bar, and improved `Follow Amb` close-up tracking.
   - Added heavy Indian rush-hour `peak` scenario (`4100 veh/hr`, `48% two_wheeler`, `27% auto_rickshaw`, `17% car`, `6% bus`, `2% ambulance`) as the live demo default with a `120 s` fast warm-up on start/reset (`sumo_net/demand/peak/peak_seed0..4.rou.xml`).
   - Re-recorded curved-network Judge Replay (`results/replay/comparison.json.gz`, `225,010` bytes, `301` frames: Fixed PaxWait `55.01 s` vs MAPPO `41.99 s`, Fixed AmbDelay `39.25 s` vs MAPPO `14.45 s`) and re-ran all 175 unseen test episodes (`results/eval.csv`, `results/report.md`).
   - Saved before/after visual verification screenshots under `docs/screenshots/baseline/` and `docs/screenshots/stage1/` .. `docs/screenshots/stage7/` (`Low` `93 FPS`, `Med` `82–105 FPS`, `High` `87–110 FPS`, `< 260` draw calls, `0` console errors in Playwright).

---

## Heavy Indian Rush-Hour (`peak`) Results (`results/eval_peak.csv`, `35` Runs, `1800 s`)

| Controller | PaxWait (s/pax) | AmbDelay (s/amb) | CorridorTime (s) | AvgQueue (veh) | MaxQueue (veh) | Throughput (veh) | Backlog | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Fixed-Time** | 112.81 ± 4.80 | 95.19 ± 12.97 | 171.65 ± 15.16 | 82.57 ± 5.52 | 148.4 ± 14.4 | 1793.6 ± 6.7 | 0.20 ± 0.40 | 0.20 ± 0.40 |
| **Actuated** | 84.28 ± 1.65 | 70.77 ± 6.59 | 147.95 ± 8.28 | 55.20 ± 1.82 | 109.8 ± 7.7 | 1843.0 ± 16.7 | 0.20 ± 0.40 | 0.20 ± 0.40 |
| **Max-Pressure** | 278.18 ± 38.65 | 179.74 ± 50.28 | 245.04 ± 52.13 | 266.61 ± 41.69 | 695.2 ± 106.5 | 1230.4 ± 98.5 | 34.80 ± 6.18 | 0.00 ± 0.00 |
| **IPPO** | 70.69 ± 1.19 | 39.76 ± 3.07 | 117.66 ± 5.16 | 53.88 ± 1.66 | 100.8 ± 5.7 | 1848.4 ± 12.8 | 0.20 ± 0.40 | 0.00 ± 0.00 |
| **IPPO-coop** | **68.32 ± 1.92** | 40.74 ± 5.73 | 118.90 ± 8.02 | **53.27 ± 3.33** | **94.0 ± 10.4** | **1849.2 ± 13.7** | 0.20 ± 0.40 | 0.00 ± 0.00 |
| **MAPPO** | 100.31 ± 41.03 | 56.93 ± 31.81 | 133.25 ± 30.29 | 83.99 ± 41.10 | 194.0 ± 142.0 | 1747.0 ± 135.5 | 9.80 ± 19.10 | 0.00 ± 0.00 |
| **MAPPO+Preempt** | 79.85 ± 9.41 | **20.17 ± 5.15** | **97.78 ± 5.17** | 61.69 ± 5.95 | 132.8 ± 47.8 | 1811.8 ± 46.0 | 0.20 ± 0.40 | 0.00 ± 0.00 |

---

## What Changed in Earlier Turn T6 (Baseline Complete)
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
