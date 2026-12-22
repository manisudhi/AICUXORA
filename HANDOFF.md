# HANDOFF — AICUXORA (PS-03)

## Latest Completed Turn
- **Turn**: T5 (Person 3 — Backend and 3D)
- **Commit Message**: `[Phase 5 - Person 3] Live MAPPO controller and demo polish`
- **Next Turn**: **T6 (Person 1 — Simulation and QA)**

---

## What Changed in Turn T5
1. Implemented CPU MARL inference controller (`marl/infer.py`):
   - `MARLController` (alias `RLController`, subclasses `BaseController`) loads any checkpoint (`mappo_best.pt`, `ippo_best.pt`, `ippo_coop_best.pt`) on CPU with `weights_only=True`.
   - Validates `ckpt["obs_dim"] == OBS_DIM` and `num_actions == NUM_PHASES` with explicit `ValueError` on mismatch, applies saved `RunningMeanStd` `obs_norm`, applies `info["action_mask"]`, and takes deterministic `argmax`.
   - Verified 100% action parity with `marl.model.select_policy_actions` across all 3 checkpoints.
2. Implemented rule-based ambulance preemption (`baselines/preemption.py`):
   - `PreemptionWrapper` wraps any `BaseController` using `info["ambulances"]` and `movement_to_phase(approach, movement)` (`0=EW_tl`, `1=NS_tl`, `2=EW_r`, `3=NS_r`).
   - Activates below `eta_threshold` (default `15.0 s`), selects smallest ETA first per junction, obeys yellow/all-red/`min_green` via `action_mask`, uses `env.set_preemption(jid, True)` only to pass `max_green` while approaching, releases immediately via `env.set_preemption(jid, False)` once passed, and mirrors `max_green` mask release to the wrapped policy.
3. Updated backend (`backend/sim_process.py`, `backend/server.py`):
   - Enabled live switching across all 5 modes (`fixed`, `actuated`, `maxpressure`, `mappo`, `mappo_preempt`) without restarting SUMO; clears any preemption overrides on switch or reset.
   - Streams `ambulance_routes` and `preempted_junctions` on ticks while keeping Fixed Contract #5 keys intact; exposes `GET /replay` for judge side-by-side comparison.
4. Recorded side-by-side judge replay (`scripts/record_replay.py` -> `results/replay/comparison.json.gz`, `161.9 KB`, `results/replay/manifest.json`):
   - Pre-selected scenario/seed before viewing results: `ambulance_frequent`, `split="test"`, `seed=100`, `horizon=300 s`, identical `.rou.xml` SHA-256 verified.
   - Recorded outcomes (`300 s`): Fixed-Time `avg_passenger_wait=55.01 s`, `ambulance_delay=39.25 s`, `corridor_time=89.53 s`, `avg_queue=18.40`, `throughput=64` vs MAPPO `avg_passenger_wait=41.99 s`, `ambulance_delay=14.45 s`, `corridor_time=75.46 s`, `avg_queue=15.38`, `throughput=66`.
5. Polished Three.js 3D viewer (`frontend/`):
   - Pulsing ambulance beacon & ground ring (`frontend/src/scene/vehicles.ts`), cyan route edge highlighting (`frontend/src/scene/city.ts`), live ambulance corridor timer, and `"Rule-based preemption ACTIVE: ..."` HUD banner.
   - Rolling KPI History canvas chart (`frontend/src/ui/kpiChart.ts`) with vertical dashed controller-switch markers and queue-carryover note.
   - Side-by-Side Judge Replay overlay (`frontend/src/ui/replayView.ts`) playing Fixed-Time vs MAPPO on one shared clock with synchronized cameras, timeline scrubber, and episode KPI summary.
6. Added `scripts/smoke_phase5.py` and Turn T5 verification screenshots under `docs/screenshots/`.

---

## Demo Launch Commands & Ports (for Person 1 — Turn T6 `run_demo.py`)
- **Backend (FastAPI + spawned SUMO)**:
  ```bash
  uvicorn backend.server:app --host 127.0.0.1 --port 8000
  ```
  - Port: `8000` (REST `/health`, `/network`, `/status`, `/replay`; WebSocket `ws://127.0.0.1:8000/ws`)
- **Frontend (Vite dev server or preview)**:
  ```bash
  cd frontend && npm install && npm run dev -- --host 127.0.0.1 --port 5173
  ```
  - Port: `5173` (proxies `/network`, `/status`, `/health`, `/replay`, and `/ws` to `127.0.0.1:8000`)
  - Production build check: `cd frontend && npm run build`
- **Verification**:
  ```bash
  python scripts/smoke_phase5.py
  ```

### Short Demo Script for Judges
1. Open `http://127.0.0.1:5173/` (`1366x768` or larger). Start on **Fixed-Time** (`mixed`, seed `0`) and point out left-hand Indian sublane traffic (`two_wheeler`, `auto_rickshaw`, `car`, `bus`, `ambulance`) and KPI dock.
2. Click **MAPPO** live (no restart) and show the controller-switch vertical marker on the **KPI History** chart.
3. Click **MAPPO+Preempt**, then **Spawn Ambulance**: observe the pulsing beacon/ring, cyan tinted corridor route, **Amb Corridor** timer, and **Rule-based preemption ACTIVE** junction banner; click **Follow Amb** to track it through the green wave.
4. Click **Judge Replay** in the top bar to play **Fixed-Time vs MAPPO** side by side on a shared clock (`ambulance_frequent`, unseen `test` seed `100`, `300 s`).

---

## Previous Turn: T4 (Person 2 — MARL and RL)
1. Added `torch==2.16.0` and `matplotlib==3.11.2` to `requirements.txt`.
2. Created `marl/` package (custom PyTorch PPO, no RLlib):
   - `marl/__init__.py` — exports `Actor`, `CentralCritic`, `LocalCritic`, `RunningMeanStd`, `PPOTrainer`, `load_policy_checkpoint`.
   - `marl/normalize.py` — Welford `RunningMeanStd` with tensor/float-only `state_dict()` (`weights_only=True` safe) and `clip=None` handling.
   - `marl/model.py` — parameter-shared `Actor` (`107 -> 2x128 tanh -> 4`), `CentralCritic` (`656 -> 2x256 tanh -> 6`), `LocalCritic` (`107 -> 2x128 tanh -> 1`), strict `apply_action_mask` (all-`False` guard + `torch.finfo(dtype).min`), `load_policy_checkpoint()`, and `select_policy_actions()`.
   - `marl/buffer.py` — `RolloutBuffer` with GAE (`gamma=0.99`, `gae_lambda=0.95`) and strict time-limit truncation bootstrapping.
   - `marl/ppo.py` — `PPOTrainer` supporting `ippo` (local critic + local reward), `ippo_coop` (local critic + cooperative mixed reward), and `mappo` (central critic + cooperative mixed reward), centered return normalization, raw unclipped `explained_var`, KL early-stopping (`1.5 * target_kl`), entropy annealing (`0.01 -> 0.001`), `algo`/`obs_dim`/`state_dim` resume checks, and CUDA RNG save/restore.
   - `marl/workers.py` — persistent `multiprocessing.get_context("spawn")` `VecTrafficEnv` (one `libsumo` simulation per worker, `torch.set_num_threads(1)`), worker exception forwarding, `poll` timeouts, safe `__init__` cleanup, `proc.kill()` escalation, and runtime `TEST_SEEDS` refusal guard.
3. Created scripts:
   - `scripts/train.py` — curriculum training (4 stages with 25% replay from earlier stages), held-out validation strictly on `split="train"` seeds `(4, 5)` (training uses seeds `(0, 1, 2, 3)`; test seeds `100..104` are NEVER touched), atomic checkpoint saves (`tmp` + `os.replace`), resume-before-CSV ordering, `val_horizon` CSV column.
   - `scripts/plot_curves.py` — plots `results/learning_curves.png` with exact `val_horizon`-matched `Fixed-Time` and `Max-Pressure` reference lines (CLI `--val-horizon`, auto-detected from CSV, deduplicated by `(algo, env_steps)`).
   - `scripts/smoke_phase4.py` — verifies tiny train, `torch.load()` default reload determinism, 0 masked actions across 100 random masks, exact resume continuity, all-`False` mask guard, mismatched `algo` resume guard, and ablation routing.
4. Generated & committed checkpoints and learning curves:
   - `checkpoints/mappo_best.pt`, `checkpoints/ippo_coop_best.pt`, `checkpoints/ippo_best.pt` (all `~125 KB`, tensors + plain Python types only; `*resume*.pt` files are gitignored).
   - `results/learning_curves.csv`, `results/learning_curves.png`.
5. Audited Turn T4 code with `code-reviewer` subagent and resolved all 7 Major, 6 Minor, and Nit findings before the final matched-budget ablation runs.

---

## Hardware & Throughput Benchmark
Measured on macOS arm64 (8 CPU cores, CPU updates since no CUDA GPU):
- `workers=1`: `308.6 env_steps/sec` (`1,543 sim_sec/sec`)
- `workers=4`: `929.0 env_steps/sec` (`4,645 sim_sec/sec`)
- `workers=6`: `1,013.0 env_steps/sec` (`5,065 sim_sec/sec`)
- During full training with dense traffic + PPO updates: `~250–318 env_steps/sec` (`~1,250–1,590 sim_sec/sec`).
- Chosen setup: `workers=6`, `rollout_steps=64`, `horizon=600 s`, `val_horizon=600 s`, `total_steps=26,880` env steps (`161,280` agent-steps per algorithm, `70` PPO updates, ~90 s per algo).

---

## Exact Train, Resume & Plot Commands
```bash
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# Verify Turn T3 and Turn T4
python scripts/smoke_phase3.py
python scripts/smoke_phase4.py

# Matched-budget ablation training (26,880 env steps each)
python scripts/train.py --algo mappo     --steps 26880 --workers 6 --rollout-steps 64 --horizon 600 --val-horizon 600 --eval-every 2688 --epochs 4 --minibatch-size 256 --seed 0
python scripts/train.py --algo ippo_coop --steps 26880 --workers 6 --rollout-steps 64 --horizon 600 --val-horizon 600 --eval-every 2688 --epochs 4 --minibatch-size 256 --seed 0
python scripts/train.py --algo ippo      --steps 26880 --workers 6 --rollout-steps 64 --horizon 600 --val-horizon 600 --eval-every 2688 --epochs 4 --minibatch-size 256 --seed 0

# Resume an interrupted run (continues from checkpoints/<algo>_resume.pt)
python scripts/train.py --algo mappo --resume --steps 53760 --workers 6 --rollout-steps 64 --horizon 600 --val-horizon 600 --eval-every 2688

# Regenerate learning curves plot with matched validation baseline references
python scripts/plot_curves.py
```

---

## Loading a Checkpoint & Selecting Actions (for Person 3 — Turn T5)
All `checkpoints/*_best.pt` files hold only CPU tensors and plain Python types (`actor`, `obs_norm`, `obs_dim`, `config`, `git_commit`, `env_steps`, `val_pax_wait`), so default `torch.load` (`weights_only=True`) works directly.

```python
from marl.model import load_policy_checkpoint, select_policy_actions

actor, obs_norm, meta = load_policy_checkpoint("checkpoints/mappo_best.pt", device="cpu")
# Inside control loop (each 5s env step):
actions = select_policy_actions(
    actor,
    obs_norm,
    obs,                 # dict[str, np.ndarray] keyed "J1".."J6"
    info["action_mask"], # dict[str, list[bool]] keyed "J1".."J6"
    device="cpu",
    deterministic=True,
)
# For mappo_preempt mode: check info["ambulances"] and call env.set_preemption(jid, True/False)
# plus bias/override to the phase serving the approaching ambulance while obeying action_mask.
```

---

## Validation Results (Held-Out `split="train"` Seeds `4` & `5`, `horizon=600 s`)
Evaluated on `("mixed", "rush_asymmetric", "ambulance_frequent")` × seeds `(4, 5)`. Test demand (`sumo_net/demand/test/`, seeds `100..104`) was **never** loaded.

| Controller | Critic / Reward | Best Step | PaxWait (s, mean ± std) | AmbDelay (s) | AvgQueue | Throughput | Teleports / Backlog | Critic EV |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Fixed-Time (tuned) | static | — | 84.33 ± 4.46 | 77.76 | — | — | — | — |
| Max-Pressure | heuristic | — | 58.57 ± 3.94 | 58.30 | — | — | — | — |
| **MAPPO** | central (`656→2×256→6`) / mixed (`β=0.8`) | 21,888 | **52.93 ± 2.58** | **36.12** | 23.3 | 261.8 | 0.0 / 0.0 | +0.83 |
| **IPPO-coop** | local (`107→2×128→1`) / mixed (`β=0.8`) | 19,200 | **48.89 ± 2.99** | **35.65** | 21.4 | 263.5 | 0.0 / 0.0 | +0.88 |
| **IPPO** | local (`107→2×128→1`) / local | 24,576 | **47.78 ± 1.39** | **22.84** | 19.8 | 265.3 | 0.0 / 0.0 | +0.91 |

All three RL policies beat both Fixed-Time and Max-Pressure with 0 teleports and 0 backlog. Full curves are in `results/learning_curves.png` and `results/learning_curves.csv`.

---

## Known Weaknesses / Honest Notes (Turn T5 & Turn T4)
- **Preemption vs `min_green`/clearance**: `PreemptionWrapper` strictly obeys `min_green=10 s`, `3 s` yellow, and `2 s` all-red, so preemption begins switching as soon as the current phase's `min_green` elapses and holds past `max_green=60 s` until the ambulance clears that junction.
- **IPPO outperformed MAPPO at the 26,880-step Turn T4 budget**: `IPPO` (`47.78 s`, `amb_delay=22.84 s`) beat both `IPPO-coop` (`48.89 s`, `amb_delay=35.65 s`) and `MAPPO` (`52.93 s`, `amb_delay=36.12 s`) on validation. Two likely causes: (1) sample efficiency — `IPPO`'s shared compact local critic (`107→2×128→1`) gets `6×` more samples per parameter than `MAPPO`'s centralized critic (`656→2×256→6`); (2) sharper ambulance credit assignment — mixing neighbor rewards (`β=0.8`) dilutes the `-200` ambulance delay signal for the specific junction holding the ambulance.
- **Training is still not fully saturated**: final approx KL remained low (`~0.0016–0.0021` vs `target_kl=0.015`) and entropy was `~0.23–0.29`, so longer training or a higher learning rate could improve `MAPPO` further.
- **Single training seed (`seed=0`)**: variance across RL training seeds has not yet been quantified; evaluation variance across unseen test scenarios and 5 seeds will be measured in Turn T6.
- **No known bugs or test failures**: `smoke_phase4.py`, `smoke_phase5.py`, and `frontend` `npm run build` all passed cleanly.

---

## Previous Turns (Summary)
- **T3 (Person 3)**: Built FastAPI/WebSocket backend (`backend/`), Three.js 3D viewer (`frontend/`), `docs/ASSETS.md`, `docs/screenshots/`, and `scripts/smoke_phase3.py`. Verified 60 FPS across Low/Medium/High quality presets and clean process shutdown.
- **T2 (Person 2)**: Built `env/` (`OBS_DIM=107`, `STATE_DIM=656`, timing/safety, unified `MetricsTracker`, reward terms/mixing, actuated TLS handoff), `baselines/` (tuned `fixed`, `actuated`, `maxpressure`), `scripts/run_baseline.py`, `scripts/tune_fixed_time.py`, `scripts/smoke_phase2.py`.
- **T1 (Person 1)**: Built repo scaffold, `docs/SPEC.md`, `scripts/sumo_setup.py`, `sumo_net/grid_2x3.net.xml`, `sumo_net/tls_phases.json`, 50 train/test demand files (`sumo_net/demand/`), and `scripts/smoke_phase1.py`.
