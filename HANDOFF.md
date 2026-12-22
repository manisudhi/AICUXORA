# HANDOFF — AICUXORA (PS-03)

## Latest Completed Turn
- **Turn**: T1 (Person 1 — Simulation and QA)
- **Commit**: `[Phase 1 - Person 1] Scaffold, SUMO 2x3 grid and demand`
- **Next Turn**: **T2 (Person 2 — MARL and RL)**

---

## What Changed in Turn T1
1. Created repo scaffold and documentation:
   - `.gitignore` (excludes `.venv/`, `__pycache__/`, `node_modules/`, `frontend/dist/`, `sumo_net/tmp/`, `*.log`, `tripinfo*.xml`, `.env`, `checkpoints/*resume*`; keeps `checkpoints/*.pt`, `results/*.csv`, `results/*.png`).
   - `README.md` with environment setup and Phase 1 quickstart.
   - `docs/SPEC.md` with the verbatim PROJECT, TEAM RELAY RULES, FOLDERS, and FIXED CONTRACTS sections.
   - `requirements.txt` pinned to `eclipse-sumo==1.29.0`, `sumo-data==1.29.0`, `libsumo==1.29.0`, `traci==1.29.0`, `sumolib==1.29.0`.
2. Implemented SUMO environment helper (`scripts/sumo_setup.py`):
   - Auto-detects `SUMO_HOME` preferring the pinned pip `eclipse-sumo` (`sumo` module) package, with fallback to `SUMO_HOME` env var or `PATH`.
   - `ensure_sumo_tools_on_path()`, `get_binary(name)` (Windows/Linux/WSL safe), and `import_traci()` (`libsumo` with fallback to `traci` on `ImportError`/`OSError`).
3. Built 2x3 left-hand SUMO network (`scripts/build_network.py`):
   - Output: `sumo_net/grid_2x3.net.xml` and `sumo_net/tls_phases.json` (built with repo-relative paths so no machine-specific absolute paths are embedded).
   - 6 signalized junctions: `J1` (0,300), `J2` (300,300), `J3` (600,300), `J4` (0,0), `J5` (300,0), `J6` (600,0).
   - 10 boundary entry/exit nodes (`N1..N3`, `S4..S6`, `W1`, `W4`, `E3`, `E6`) spaced 300 m out from perimeter junctions.
   - Built with `netconvert --lefthand --no-turnarounds`.
   - Every approach entering `J1..J6` has 2 main lanes (width `3.5 m`, length `221.5–236.0 m` >= `200 m`) plus a `41.5 m` 3-lane stop-line pocket (`<edge_id>.240`) where lane `2` is a dedicated right-turn pocket (`dir="r"`), lane `1` is through (`dir="s"`), and lane `0` is left+through (`dir="l","s"`).
   - 4 conflict-free green phases per junction (`0=EW_through_left`, `1=NS_through_left`, `2=EW_protected_right`, `3=NS_protected_right`), matching 3 s yellow and 2 s all-red, verified against SUMO's `<request foes="...">` matrix.
4. Generated seeded reproducible demand (`scripts/make_demand.py`):
   - Output: `sumo_net/vtypes.add.xml`, `sumo_net/grid_2x3.sumocfg`, `sumo_net/demand/manifest.json`, and 50 `.rou.xml` files (`1800 s` horizon).
   - 5 scenarios: `cars_light`, `mixed`, `rush_asymmetric`, `spillback_stress`, `ambulance_frequent`.
   - Train seeds `[0, 1, 2, 3, 4]` in `sumo_net/demand/train/`; unseen test seeds `[100, 101, 102, 103, 104]` in `sumo_net/demand/test/`.
   - Vehicle types with `laneChangeModel="SL2015"`, `latAlignment="arbitrary"`, `<param key="passengers" value="..."/>`:
     - `two_wheeler` (`passengers=1.2`), `auto_rickshaw` (`passengers=2.5`), `car` (`passengers=2.0`), `bus` (`passengers=40`), `ambulance` (`vClass="emergency"`, `passengers=1.0`, `has.bluelight.device=false`).
5. Verified via `scripts/smoke_phase1.py` (all 5 scenarios passed 600 s headless under `libsumo`, 0 teleports, 0 pending insertion backlog via `traci.simulation.getPendingVehicles()`, all 5 vTypes + `passengers`/`bluelight` params verified, left-hand geometry verified, sublane side-by-side verified).

---

## Exact Commands to Reproduce / Verify
```bash
python -m venv .venv
# Windows:
.venv\Scripts\activate
# Linux / WSL:
source .venv/bin/activate

pip install -r requirements.txt
python scripts/sumo_setup.py
python scripts/build_network.py
python scripts/make_demand.py
python scripts/smoke_phase1.py
```

---

## File & Interface Contracts
- `scripts/sumo_setup.py`:
  - `get_sumo_home() -> Path`
  - `ensure_sumo_tools_on_path() -> Path`
  - `get_binary(name: str) -> str`
  - `import_traci() -> tuple[module, str]` (`"libsumo"` or `"traci"`)
- `sumo_net/grid_2x3.net.xml`: Compiled 2x3 `--lefthand` network.
- `sumo_net/tls_phases.json`:
  - `junctions`: `["J1", "J2", "J3", "J4", "J5", "J6"]`
  - `neighbors`: `{"J1": {"N": null, "E": "J2", "S": "J4", "W": null}, ...}` (`[N, E, S, W]` order)
  - `tls[jid]`: `num_links`, `green_states["0".."3"]`, `yellow_states["0".."3"]`, `all_red`, `sumo_phase_indices["0".."3"]` (`0, 3, 6, 9`), and per-link `{index, from_lane, to_lane, direction, axis}`.
- `sumo_net/demand/manifest.json`: Maps `files["train"|"test"][scenario][seed] -> {path, counts, total}`.
- `scripts/make_demand.py`: Exposes `generate_route_file(scenario, seed, out_path, route_table, duration_sec=1800)` and CLI `--scenario --seed --out` if additional on-the-fly seeds are needed.

---

## Known Problems / Important Notes for Person 2 (Turn T2)
- **Reading `passengers` Parameter in TraCI**: `<param key="passengers" value="..."/>` is defined on each `<vType>`, NOT per `<vehicle>`. Calling `traci.vehicle.getParameter(vid, "passengers")` returns `""` — read it via `traci.vehicletype.getParameter(vtype_id, "passengers")` (and cache by `vtype_id` at episode start).
- **Split Approach Edges (`<edge>.240`)**: Because SUMO `<split pos="240" lanes="0 1 2"/>` is used to create the 3rd dedicated right-turn pocket lane at each junction stop line, each approach into `J1..J6` consists of a `~41.5 m` 3-lane stop-line edge (`<from>_to_<J>.240`) preceded by a `221.5–236.0 m` 2-lane upstream edge (`<from>_to_<J>`). When computing the `0–25 m`, `25–75 m`, and `75–150 m` approach zones in `env/traffic_env.py`, walk upstream from the `.240` stop-line edge into its predecessor edge so the `25–75 m` and `75–150 m` zones capture traffic on the main 2-lane link.
- **SUMO Simulation Flags**: Always pass `--lateral-resolution 0.8` when starting SUMO/libsumo so `SL2015` sublane physics are active. Keep `--device.bluelight.probability` unset / off.
- **libsumo Process Isolation**: `libsumo` only allows one simulation per process (sequential `start`/`close` in one process works, as verified in `smoke_phase1.py`; parallel rollouts must use `multiprocessing.get_context("spawn")` with `if __name__ == "__main__":`).
- **No known failures**: `smoke_phase1.py` passed cleanly with 0 teleports and 0 pending insertion backlog on all 5 scenarios.
