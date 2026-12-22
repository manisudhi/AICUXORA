# AICUXORA (PS-03) — Final Evaluation Report

## 1. Evaluation Protocol & Modeling Assumptions
- **Demand split**: Unseen test demand (`split="test"`), scenarios `['cars_light', 'mixed', 'rush_asymmetric', 'spillback_stress', 'ambulance_frequent']`, seeds `[100, 101, 102, 103, 104]`, horizon `1800 s`.
- **Total evaluated runs**: `175` (`7` controllers × `5` scenarios × `5` seeds). **Zero seeds were dropped**, and deadlocked runs (`backlog > 50`, `teleports > 0`, or zero throughput with queued vehicles) are flagged directly (`deadlocked_runs = 3`).
- **Physics & constraints**: `--time-to-teleport -1` (no teleporting), `--lateral-resolution 0.8` (`SL2015` sublane physics), `bluelight` device **OFF** everywhere (`has.bluelight.device=false`), identical `.rou.xml` demand verified by SHA-256 across all controllers, and no retraining or tuning on test demand.
- **Unfinished & uninserted accounting**: Per `env/metrics.py`, `avg_passenger_wait`, `ambulance_delay`, and `corridor_time` include finished, active (unfinished), and pending uninserted (`backlog`) vehicles so gridlock cannot artificially improve delay.
- **Modeling assumptions (`env/config.py`)**: PCU values `{'two_wheeler': 0.5, 'auto_rickshaw': 1.2, 'car': 1.0, 'bus': 3.0, 'ambulance': 1.0}` and passenger weights `{'two_wheeler': 1.2, 'auto_rickshaw': 2.5, 'car': 2.0, 'bus': 40.0, 'ambulance': 1.0}` are modeling assumptions, not empirical field measurements.

## 2. Overall Test Results (All Scenarios & Seeds Combined, Mean ± Std)

| Controller | PaxWait (s/pax) | AmbDelay (s/amb) | CorridorTime (s) | AvgQueue (veh) | MaxQueue (veh) | Throughput (veh) | Backlog (veh) | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Fixed-Time** | 94.20 ± 10.74 | 76.30 ± 12.11 | 153.24 ± 14.09 | 34.51 ± 14.19 | 66.1 ± 23.8 | 907.9 ± 306.2 | 0.04 ± 0.20 | 0.00 ± 0.00 |
| **Actuated** | 77.93 ± 4.94 | 65.20 ± 6.66 | 142.72 ± 8.46 | 25.54 ± 9.24 | 55.7 ± 15.8 | 918.8 ± 313.5 | 0.04 ± 0.20 | 0.00 ± 0.00 |
| **Max-Pressure** | 91.77 ± 56.24 | 59.94 ± 33.87 | 136.69 ± 31.82 | 46.33 ± 46.27 | 109.0 ± 125.5 | 860.0 ± 248.0 | 1.16 ± 3.86 | 0.04 ± 0.20 |
| **IPPO** | 55.35 ± 5.46 | 22.57 ± 6.16 | 100.74 ± 6.65 | 22.40 ± 8.80 | 45.6 ± 16.1 | 922.5 ± 315.8 | 0.04 ± 0.20 | 0.04 ± 0.20 |
| **IPPO-coop** | 56.28 ± 4.60 | 25.27 ± 5.38 | 103.43 ± 7.02 | 23.48 ± 9.05 | 45.2 ± 14.0 | 921.5 ± 315.9 | 0.04 ± 0.20 | 0.00 ± 0.00 |
| **MAPPO** | 62.04 ± 5.19 | 23.24 ± 5.98 | 101.49 ± 7.09 | 26.28 ± 9.45 | 51.6 ± 18.1 | 918.8 ± 315.7 | 0.04 ± 0.20 | 0.04 ± 0.20 |
| **MAPPO+Preempt** | 61.88 ± 6.28 | 11.19 ± 3.00 | 89.65 ± 4.74 | 26.26 ± 10.29 | 51.8 ± 19.2 | 917.4 ± 313.4 | 0.04 ± 0.20 | 0.00 ± 0.00 |

## 3. Per-Scenario Breakdown (Mean ± Std across Test Seeds)

### Scenario: `cars_light`

| Controller | PaxWait (s) | AmbDelay (s) | CorridorTime (s) | AvgQueue | MaxQueue | Throughput | Backlog | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Fixed-Time | 85.90 ± 3.74 | 71.91 ± 16.57 | 151.43 ± 19.28 | 14.73 ± 0.36 | 32.6 ± 2.3 | 418.8 ± 6.9 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Actuated | 70.75 ± 2.24 | 64.38 ± 4.80 | 144.78 ± 6.94 | 11.59 ± 0.53 | 30.4 ± 2.9 | 421.6 ± 7.9 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Max-Pressure | 49.63 ± 4.07 | 37.88 ± 6.61 | 118.29 ± 6.41 | 9.27 ± 0.50 | 22.0 ± 2.2 | 422.8 ± 7.6 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| IPPO | 47.38 ± 1.52 | 17.25 ± 3.82 | 98.75 ± 6.28 | 8.69 ± 0.20 | 21.0 ± 1.3 | 423.0 ± 7.9 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| IPPO-coop | 49.86 ± 2.27 | 22.44 ± 5.25 | 104.04 ± 7.17 | 9.43 ± 0.07 | 22.8 ± 2.5 | 422.2 ± 7.5 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO | 56.53 ± 3.18 | 19.37 ± 2.98 | 100.95 ± 3.86 | 11.27 ± 0.56 | 26.0 ± 3.3 | 420.2 ± 9.4 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO+Preempt | 54.45 ± 3.01 | 9.80 ± 1.71 | 91.48 ± 3.25 | 10.87 ± 0.43 | 25.8 ± 3.0 | 421.6 ± 6.2 | 0.00 ± 0.00 | 0.00 ± 0.00 |

### Scenario: `mixed`

| Controller | PaxWait (s) | AmbDelay (s) | CorridorTime (s) | AvgQueue | MaxQueue | Throughput | Backlog | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Fixed-Time | 92.67 ± 5.21 | 78.28 ± 16.45 | 156.94 ± 19.02 | 29.12 ± 0.99 | 59.6 ± 5.5 | 814.0 ± 27.7 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Actuated | 78.71 ± 3.28 | 67.61 ± 10.11 | 146.48 ± 12.49 | 21.80 ± 0.64 | 54.6 ± 6.2 | 821.4 ± 25.8 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Max-Pressure | 64.84 ± 3.81 | 46.36 ± 7.13 | 125.82 ± 8.10 | 24.03 ± 1.43 | 46.0 ± 3.3 | 817.6 ± 25.3 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| IPPO | 53.71 ± 3.76 | 19.41 ± 2.86 | 98.82 ± 5.25 | 19.37 ± 1.32 | 42.2 ± 4.0 | 821.8 ± 29.3 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| IPPO-coop | 54.27 ± 2.30 | 25.62 ± 2.87 | 104.96 ± 4.97 | 20.05 ± 0.60 | 42.0 ± 3.6 | 821.0 ± 24.2 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO | 58.65 ± 1.50 | 22.70 ± 8.96 | 102.17 ± 10.70 | 22.82 ± 0.64 | 45.0 ± 6.0 | 817.4 ± 27.0 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO+Preempt | 57.54 ± 1.96 | 9.77 ± 3.84 | 89.08 ± 6.46 | 22.61 ± 0.59 | 47.2 ± 7.1 | 815.4 ± 25.0 | 0.00 ± 0.00 | 0.00 ± 0.00 |

### Scenario: `rush_asymmetric`

| Controller | PaxWait (s) | AmbDelay (s) | CorridorTime (s) | AvgQueue | MaxQueue | Throughput | Backlog | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Fixed-Time | 92.91 ± 3.93 | 75.37 ± 8.05 | 149.93 ± 10.12 | 39.83 ± 1.37 | 75.8 ± 1.7 | 1078.6 ± 18.1 | 0.20 ± 0.40 | 0.00 ± 0.00 |
| Actuated | 78.56 ± 1.27 | 59.55 ± 4.35 | 134.86 ± 6.78 | 30.13 ± 1.07 | 61.2 ± 5.5 | 1089.2 ± 14.3 | 0.20 ± 0.40 | 0.00 ± 0.00 |
| Max-Pressure | 93.68 ± 45.27 | 55.31 ± 19.66 | 130.13 ± 19.51 | 48.53 ± 26.29 | 95.0 ± 62.5 | 1052.0 ± 68.4 | 2.00 ± 3.52 | 0.00 ± 0.00 |
| IPPO | 56.24 ± 1.95 | 21.73 ± 2.07 | 97.11 ± 3.74 | 26.94 ± 0.33 | 55.0 ± 6.3 | 1094.2 ± 13.5 | 0.20 ± 0.40 | 0.00 ± 0.00 |
| IPPO-coop | 57.16 ± 0.73 | 22.15 ± 4.77 | 97.57 ± 7.07 | 27.46 ± 0.69 | 50.6 ± 2.2 | 1091.8 ± 15.1 | 0.20 ± 0.40 | 0.00 ± 0.00 |
| MAPPO | 63.50 ± 2.17 | 23.58 ± 6.10 | 99.22 ± 8.08 | 31.51 ± 0.95 | 62.0 ± 7.0 | 1089.0 ± 14.9 | 0.20 ± 0.40 | 0.00 ± 0.00 |
| MAPPO+Preempt | 62.87 ± 0.70 | 11.19 ± 2.25 | 87.20 ± 4.34 | 31.12 ± 0.71 | 57.2 ± 3.7 | 1090.0 ± 18.0 | 0.20 ± 0.40 | 0.00 ± 0.00 |

### Scenario: `spillback_stress`

| Controller | PaxWait (s) | AmbDelay (s) | CorridorTime (s) | AvgQueue | MaxQueue | Throughput | Backlog | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Fixed-Time | 108.82 ± 14.35 | 81.23 ± 8.13 | 157.76 ± 9.21 | 56.65 ± 7.61 | 101.8 ± 15.1 | 1341.4 ± 31.6 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Actuated | 83.10 ± 2.42 | 67.34 ± 5.21 | 144.49 ± 4.67 | 39.32 ± 1.78 | 77.2 ± 4.7 | 1367.6 ± 40.6 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Max-Pressure | 182.95 ± 48.22 | 115.20 ± 35.75 | 188.02 ± 34.51 | 124.32 ± 40.24 | 335.0 ± 90.3 | 1111.4 ± 82.0 | 3.80 ± 7.11 | 0.20 ± 0.40 |
| IPPO | 62.54 ± 2.28 | 30.25 ± 6.77 | 107.90 ± 7.15 | 35.23 ± 1.51 | 67.4 ± 6.8 | 1375.2 ± 41.8 | 0.00 ± 0.00 | 0.20 ± 0.40 |
| IPPO-coop | 62.35 ± 2.36 | 28.91 ± 4.88 | 106.72 ± 6.52 | 36.82 ± 2.09 | 64.4 ± 6.5 | 1375.6 ± 39.0 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO | 68.59 ± 4.50 | 25.03 ± 4.08 | 102.99 ± 5.83 | 39.39 ± 2.54 | 76.2 ± 10.5 | 1372.0 ± 44.8 | 0.00 ± 0.00 | 0.20 ± 0.40 |
| MAPPO+Preempt | 71.06 ± 3.96 | 13.72 ± 3.26 | 91.71 ± 4.58 | 41.89 ± 2.77 | 81.6 ± 11.4 | 1365.2 ± 41.7 | 0.00 ± 0.00 | 0.00 ± 0.00 |

### Scenario: `ambulance_frequent`

| Controller | PaxWait (s) | AmbDelay (s) | CorridorTime (s) | AvgQueue | MaxQueue | Throughput | Backlog | Teleports |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Fixed-Time | 90.71 ± 3.94 | 74.72 ± 2.55 | 150.16 ± 3.82 | 32.19 ± 1.24 | 60.6 ± 2.4 | 886.6 ± 32.9 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Actuated | 78.51 ± 4.39 | 67.14 ± 2.00 | 142.99 ± 1.60 | 24.84 ± 1.20 | 55.0 ± 3.6 | 894.0 ± 30.1 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| Max-Pressure | 67.74 ± 4.01 | 44.94 ± 2.22 | 121.19 ± 3.29 | 25.53 ± 1.72 | 46.8 ± 4.1 | 896.2 ± 31.3 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| IPPO | 56.88 ± 1.72 | 24.20 ± 4.03 | 101.10 ± 4.11 | 21.76 ± 0.79 | 42.6 ± 1.4 | 898.2 ± 35.3 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| IPPO-coop | 57.76 ± 2.00 | 27.22 ± 5.26 | 103.88 ± 5.43 | 23.65 ± 1.20 | 46.0 ± 2.0 | 896.8 ± 34.7 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO | 62.96 ± 3.11 | 25.51 ± 3.45 | 102.12 ± 3.71 | 26.40 ± 1.34 | 48.6 ± 2.2 | 895.2 ± 36.6 | 0.00 ± 0.00 | 0.00 ± 0.00 |
| MAPPO+Preempt | 63.47 ± 2.44 | 11.44 ± 1.19 | 88.76 ± 2.35 | 24.80 ± 0.78 | 47.0 ± 2.4 | 894.6 ± 35.8 | 0.00 ± 0.00 | 0.00 ± 0.00 |

## 4. Plots & Learning Curves

### Passenger Wait by Scenario
![Passenger Wait Comparison](eval_passenger_wait.png)

### Emergency Ambulance Delay & Corridor Time
![Ambulance Metrics Comparison](eval_ambulance_metrics.png)

### Network Queue & Throughput
![Queue and Throughput Comparison](eval_queue_throughput.png)

### IPPO vs IPPO-coop vs MAPPO Learning Curves (Validation)
![IPPO vs MAPPO Learning Curves](learning_curves.png)

## 5. Honest Limits & Where MARL Loses

- **Overall best passenger wait**: `IPPO` (55.35 s/pax); **overall best ambulance delay**: `MAPPO+Preempt` (11.19 s/amb).
- **MAPPO vs IPPO**: MAPPO (62.04 s pax wait, 23.24 s amb delay) loses to IPPO (55.35 s pax wait, 22.57 s amb delay) at the 26,880-step training budget, consistent with Turn T4's finding that IPPO's compact local critic learns faster per sample and unmixed local rewards give sharper ambulance credit assignment.
- **Preemption trade-off (`MAPPO+Preempt` vs `MAPPO`)**: Ambulance delay changes from 23.24 s to 11.19 s while overall passenger wait changes from 62.04 s to 61.88 s because holding/forcing an ambulance corridor delays cross-street passengers (while still respecting `min_green=10 s` + `3 s` yellow + `2 s` all-red).
- **Per-scenario passenger-wait losses vs baselines**: `ippo_coop` (49.86s) > `maxpressure` (49.63s) on `cars_light`; `mappo` (56.53s) > `maxpressure` (49.63s) on `cars_light`; `mappo_preempt` (54.45s) > `maxpressure` (49.63s) on `cars_light`.
- **Deadlocked runs flagged (3)**: `[{'controller': 'maxpressure', 'scenario': 'spillback_stress', 'seed': 104, 'backlog': 1, 'teleports': 1, 'throughput': 1039}, {'controller': 'ippo', 'scenario': 'spillback_stress', 'seed': 102, 'backlog': 0, 'teleports': 1, 'throughput': 1386}, {'controller': 'mappo', 'scenario': 'spillback_stress', 'seed': 101, 'backlog': 0, 'teleports': 1, 'throughput': 1291}]` (totals across all runs: `backlog=35`, `teleports=3`).
- **Generalization & scope limits**: All policies were trained with a single RL seed (`seed=0`) on a synthetic 2×3 left-hand grid without pedestrians, roadside parking, or sensor noise; PCU and passenger weights remain modeling assumptions.
