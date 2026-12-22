# AICUXORA — Multi-Agent RL Traffic Signal Control (PS-03)

Multi-agent RL control of 6 traffic signals in SUMO with Indian mixed, lane-free (sublane) traffic, compared against baselines and visualized live in a Three.js 3D city.

## Setup (Python 3.10–3.12)

```bash
python -m venv .venv
# Windows:
.venv\Scripts\activate
# Linux / macOS / WSL:
source .venv/bin/activate

pip install -r requirements.txt
```

## Phase 1: SUMO 2x3 Grid & Demand

Build the network, generate train/test demand, and run the phase 1 smoke test:

```bash
python scripts/smoke_phase1.py
```

See [docs/SPEC.md](docs/SPEC.md) for the full project specification and fixed contracts, and [HANDOFF.md](HANDOFF.md) for current status.
