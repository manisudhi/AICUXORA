"""Phase 1 smoke test: build network, run all 5 scenarios 600s headless, verify contracts."""

from __future__ import annotations

import json
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.build_network import JUNCTIONS, build_network  # noqa: E402
from scripts.make_demand import SCENARIOS, generate_all  # noqa: E402
from scripts.sumo_setup import ensure_sumo_tools_on_path, get_binary, import_traci  # noqa: E402

ensure_sumo_tools_on_path()
import sumolib  # type: ignore  # noqa: E402

EXPECTED_VTYPES = {"two_wheeler", "auto_rickshaw", "car", "bus", "ambulance"}


def verify_network_structure(net_path: Path) -> None:
    root = ET.parse(net_path).getroot()
    if root.attrib.get("lefthand") != "true":
        # SUMO also stores lefthand on <net> or <lefthand value="true"/>
        lh_elem = root.find(".//lefthand")
        if lh_elem is None or lh_elem.attrib.get("value") != "true":
            raise AssertionError("Network is not configured for left-hand traffic (--lefthand).")

    net = sumolib.net.readNet(str(net_path))
    tls_ids = {t.getID() for t in net.getTrafficLights()}
    assert tls_ids == set(JUNCTIONS.keys()), f"Expected {set(JUNCTIONS.keys())}, got {tls_ids}"

    main_edges = [
        e for e in net.getEdges() if not e.isSpecial() and ".240" not in e.getID()
    ]
    min_len = min(e.getLength() for e in main_edges)
    assert min_len >= 200.0, f"Main link shorter than 200m: {min_len}"

    # Verify stop-line pocket edges have 3 lanes and lane 2 is right-turn only
    pocket_edges = [e for e in net.getEdges() if not e.isSpecial() and ".240" in e.getID()]
    assert len(pocket_edges) == 24, f"Expected 24 pocket edges (4 per junction), got {len(pocket_edges)}"
    for pe in pocket_edges:
        assert pe.getLaneNumber() == 3, f"Pocket edge {pe.getID()} has {pe.getLaneNumber()} lanes"
        lane2 = pe.getLane(2)
        dirs = {c.getDirection() for c in lane2.getOutgoing()}
        assert dirs == {"r"}, f"Pocket lane {lane2.getID()} expected right-turn only, got {dirs}"

    # Verify bluelight device is OFF in vtypes
    vtypes_root = ET.parse(ROOT / "sumo_net" / "vtypes.add.xml").getroot()
    for vt in vtypes_root.findall("vType"):
        for param in vt.findall("param"):
            if param.attrib.get("key") == "has.bluelight.device":
                assert param.attrib.get("value") == "false", "Bluelight device must be OFF"

    print(
        f"[NET OK] 6 TLS={sorted(tls_ids)}, lefthand=true, "
        f"min_main_len={min_len:.1f}m, 24 right-turn pockets verified."
    )


def run_scenario_600s(scenario: str, net_path: Path, route_path: Path) -> dict:
    traci, backend = import_traci()
    sumo_bin = get_binary("sumo")

    cmd = [
        sumo_bin,
        "-n", str(net_path),
        "-r", str(route_path),
        "--begin", "0",
        "--end", "600",
        "--step-length", "1.0",
        "--lateral-resolution", "0.8",
        "--no-step-log", "true",
        "--no-warnings", "true",
    ]

    traci.start(cmd)
    try:
        tls_list = traci.trafficlight.getIDList()
        assert len(tls_list) == 6, f"Expected 6 TLS in TraCI, got {len(tls_list)}: {tls_list}"

        seen_types: set[str] = set()
        side_by_side_events = 0
        side_by_side_example = None
        teleports = 0
        total_departed = 0
        total_arrived = 0

        for step in range(600):
            traci.simulationStep()
            teleports += traci.simulation.getStartingTeleportNumber()
            total_departed += traci.simulation.getDepartedNumber()
            total_arrived += traci.simulation.getArrivedNumber()

            # Inspect newly departed vehicles for vType coverage
            for vid in traci.simulation.getDepartedIDList():
                seen_types.add(traci.vehicle.getTypeID(vid))

            # Check sublane side-by-side occupancy on normal (non-internal) lanes
            lane_vehicles: dict[str, list[tuple[str, float, float, float]]] = defaultdict(list)
            for vid in traci.vehicle.getIDList():
                lane_id = traci.vehicle.getLaneID(vid)
                if not lane_id or lane_id.startswith(":"):
                    continue
                pos = traci.vehicle.getLanePosition(vid)
                length = traci.vehicle.getLength(vid)
                lat = traci.vehicle.getLateralLanePosition(vid)
                lane_vehicles[lane_id].append((vid, pos - length, pos, lat))

            for lane_id, vehs in lane_vehicles.items():
                if len(vehs) < 2:
                    continue
                vehs.sort(key=lambda item: item[1])
                for i in range(len(vehs)):
                    v1, s1, e1, l1 = vehs[i]
                    for j in range(i + 1, len(vehs)):
                        v2, s2, e2, l2 = vehs[j]
                        if s2 >= e1:
                            break
                        if min(e1, e2) - max(s1, s2) > 0.2 and abs(l1 - l2) > 0.1:
                            side_by_side_events += 1
                            if side_by_side_example is None:
                                side_by_side_example = (
                                    f"t={step} lane={lane_id} {v1}(lat={l1:.2f}) & {v2}(lat={l2:.2f})"
                                )

        loaded = traci.simulation.getLoadedNumber()
        departed_total = total_departed
        backlog = max(0, loaded - departed_total)
        active_end = traci.vehicle.getIDCount()

        assert seen_types == EXPECTED_VTYPES, (
            f"[{scenario}] Missing vehicle types: {EXPECTED_VTYPES - seen_types}"
        )
        assert side_by_side_events > 0, (
            f"[{scenario}] Expected two vehicles side-by-side in one lane via SL2015 sublane model"
        )

        return {
            "scenario": scenario,
            "backend": backend,
            "loaded": loaded,
            "departed": departed_total,
            "arrived": total_arrived,
            "active_end": active_end,
            "backlog": backlog,
            "teleports": teleports,
            "side_by_side_events": side_by_side_events,
            "side_by_side_example": side_by_side_example,
            "types": sorted(seen_types),
        }
    finally:
        traci.close()


def main() -> None:
    net_path, _ = build_network()
    manifest_path = ROOT / "sumo_net" / "demand" / "manifest.json"
    if not manifest_path.exists():
        manifest_path = generate_all()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    verify_network_structure(net_path)

    train_seed = str(manifest["train_seeds"][0])
    results = []
    for scenario in SCENARIOS:
        route_rel = manifest["files"]["train"][scenario][train_seed]["path"]
        route_path = ROOT / route_rel
        res = run_scenario_600s(scenario, net_path, route_path)
        results.append(res)
        print(
            f"[SIM OK] {res['scenario']:18s} | backend={res['backend']} | "
            f"departed={res['departed']:3d} | arrived={res['arrived']:3d} | "
            f"backlog={res['backlog']:3d} | teleports={res['teleports']:2d} | "
            f"side_by_side={res['side_by_side_events']:5d} | "
            f"example=({res['side_by_side_example']})"
        )

    print("\nPhase 1 smoke test PASSED for all 5 scenarios.")


if __name__ == "__main__":
    main()
