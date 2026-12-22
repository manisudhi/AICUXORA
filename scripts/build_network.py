"""Build the 2x3 left-hand SUMO network with right-turn pockets and 4-phase signals."""

from __future__ import annotations

import json
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.sumo_setup import ensure_sumo_tools_on_path, get_binary  # noqa: E402

ensure_sumo_tools_on_path()
import sumolib  # type: ignore  # noqa: E402

JUNCTIONS = {
    "J1": (0.0, 300.0),
    "J2": (300.0, 300.0),
    "J3": (600.0, 300.0),
    "J4": (0.0, 0.0),
    "J5": (300.0, 0.0),
    "J6": (600.0, 0.0),
}

BOUNDARY_NODES = {
    "N1": (0.0, 600.0),
    "N2": (300.0, 600.0),
    "N3": (600.0, 600.0),
    "S4": (0.0, -300.0),
    "S5": (300.0, -300.0),
    "S6": (600.0, -300.0),
    "W1": (-300.0, 300.0),
    "W4": (-300.0, 0.0),
    "E3": (900.0, 300.0),
    "E6": (900.0, 0.0),
}

# Undirected road segments: (node_a, node_b)
ROAD_LINKS = [
    # Horizontal north row (y=300)
    ("W1", "J1"),
    ("J1", "J2"),
    ("J2", "J3"),
    ("J3", "E3"),
    # Horizontal south row (y=0)
    ("W4", "J4"),
    ("J4", "J5"),
    ("J5", "J6"),
    ("J6", "E6"),
    # Vertical col 1 (x=0)
    ("N1", "J1"),
    ("J1", "J4"),
    ("J4", "S4"),
    # Vertical col 2 (x=300)
    ("N2", "J2"),
    ("J2", "J5"),
    ("J5", "S5"),
    # Vertical col 3 (x=600)
    ("N3", "J3"),
    ("J3", "J6"),
    ("J6", "S6"),
]

NEIGHBORS = {
    "J1": {"N": None, "E": "J2", "S": "J4", "W": None},
    "J2": {"N": None, "E": "J3", "S": "J5", "W": "J1"},
    "J3": {"N": None, "E": None, "S": "J6", "W": "J2"},
    "J4": {"N": "J1", "E": "J5", "S": None, "W": None},
    "J5": {"N": "J2", "E": "J6", "S": None, "W": "J4"},
    "J6": {"N": "J3", "E": None, "S": None, "W": "J5"},
}

GREEN_DURATIONS = {0: 25, 1: 25, 2: 15, 3: 15}
YELLOW_DURATION = 3
ALL_RED_DURATION = 2


def _write_nodes_and_edges(tmp_dir: Path) -> tuple[Path, Path]:
    nod_path = tmp_dir / "grid.nod.xml"
    edg_path = tmp_dir / "grid.edg.xml"

    nod_lines = ['<nodes>']
    for jid, (x, y) in JUNCTIONS.items():
        nod_lines.append(
            f'    <node id="{jid}" x="{x:.1f}" y="{y:.1f}" type="traffic_light" tl="{jid}"/>'
        )
    for nid, (x, y) in BOUNDARY_NODES.items():
        nod_lines.append(
            f'    <node id="{nid}" x="{x:.1f}" y="{y:.1f}" type="priority"/>'
        )
    nod_lines.append('</nodes>')
    nod_path.write_text("\n".join(nod_lines) + "\n", encoding="utf-8")

    edg_lines = ['<edges>']
    for u, v in ROAD_LINKS:
        for src, dst in ((u, v), (v, u)):
            eid = f"{src}_to_{dst}"
            if dst in JUNCTIONS:
                # 2 lanes upstream (>=200m) + dedicated 3rd right-turn pocket at stop line
                edg_lines.append(
                    f'    <edge id="{eid}" from="{src}" to="{dst}" numLanes="2" speed="13.89" width="3.5">'
                )
                edg_lines.append('        <split pos="240" lanes="0 1 2"/>')
                edg_lines.append('    </edge>')
            else:
                edg_lines.append(
                    f'    <edge id="{eid}" from="{src}" to="{dst}" numLanes="2" speed="13.89" width="3.5"/>'
                )
    edg_lines.append('</edges>')
    edg_path.write_text("\n".join(edg_lines) + "\n", encoding="utf-8")
    return nod_path, edg_path


def _edge_axis(edge) -> str:
    fx, fy = edge.getFromNode().getCoord()
    tx, ty = edge.getToNode().getCoord()
    return "EW" if abs(tx - fx) >= abs(ty - fy) else "NS"


def _verify_no_conflicts(net_xml: Path, jid: str, state: str, phase_idx: int) -> None:
    root = ET.parse(net_xml).getroot()
    j_elem = root.find(f'.//junction[@id="{jid}"]')
    if j_elem is None:
        raise RuntimeError(f"Junction {jid} not found in {net_xml}")
    requests = {int(req.attrib["index"]): req.attrib["foes"] for req in j_elem.findall("request")}
    n = len(state)
    green_indices = [i for i, ch in enumerate(state) if ch in ("G", "g")]
    for i in green_indices:
        foes = requests[i]
        for j in green_indices:
            if i == j:
                continue
            # SUMO foes bitstring is right-to-left (index 0 is foes[-1])
            if foes[n - 1 - j] == "1":
                raise RuntimeError(
                    f"Conflict detected at {jid} phase {phase_idx}: link {i} conflicts with link {j} (state={state})"
                )


def build_network() -> tuple[Path, Path]:
    sumo_net_dir = ROOT / "sumo_net"
    tmp_dir = sumo_net_dir / "tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    nod_path, edg_path = _write_nodes_and_edges(tmp_dir)
    netconvert = get_binary("netconvert")

    initial_net = tmp_dir / "initial.net.xml"
    subprocess.run(
        [
            netconvert,
            "-n", nod_path.relative_to(ROOT).as_posix(),
            "-e", edg_path.relative_to(ROOT).as_posix(),
            "-o", initial_net.relative_to(ROOT).as_posix(),
            "--lefthand",
            "--no-turnarounds",
            "--tls.discard-simple", "false",
        ],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )

    net = sumolib.net.readNet(str(initial_net))
    tls_metadata: dict[str, dict] = {}
    tll_lines = ['<tlLogics>']

    for jid in sorted(JUNCTIONS.keys()):
        tls = net.getTLS(jid)
        conns = tls.getConnections()
        max_idx = max(idx for _, _, idx in conns)
        n_links = max_idx + 1

        link_info = [None] * n_links
        for in_lane, out_lane, idx in conns:
            in_edge = in_lane.getEdge()
            matching = [c for c in in_lane.getOutgoing() if c.getToLane() == out_lane]
            if not matching:
                raise RuntimeError(f"Missing outgoing connection for {in_lane.getID()} -> {out_lane.getID()}")
            direction = matching[0].getDirection()
            axis = _edge_axis(in_edge)
            link_info[idx] = {
                "index": idx,
                "from_lane": in_lane.getID(),
                "to_lane": out_lane.getID(),
                "direction": direction,
                "axis": axis,
            }

        if any(item is None for item in link_info):
            raise RuntimeError(f"Unmapped link indices at {jid}: {link_info}")

        # Build the 4 contract green states:
        # 0 = EW through+left, 1 = NS through+left, 2 = EW protected right, 3 = NS protected right
        green_states = {}
        yellow_states = {}
        for phase_idx in range(4):
            chars = []
            for item in link_info:
                ax = item["axis"]
                d = item["direction"]
                is_green = (
                    (phase_idx == 0 and ax == "EW" and d in ("s", "l"))
                    or (phase_idx == 1 and ax == "NS" and d in ("s", "l"))
                    or (phase_idx == 2 and ax == "EW" and d == "r")
                    or (phase_idx == 3 and ax == "NS" and d == "r")
                )
                chars.append("G" if is_green else "r")
            g_state = "".join(chars)
            _verify_no_conflicts(initial_net, jid, g_state, phase_idx)
            green_states[str(phase_idx)] = g_state
            yellow_states[str(phase_idx)] = "".join("y" if c == "G" else "r" for c in g_state)

        all_red = "r" * n_links

        tll_lines.append(f'    <tlLogic id="{jid}" type="static" programID="0" offset="0">')
        for phase_idx in range(4):
            tll_lines.append(
                f'        <phase duration="{GREEN_DURATIONS[phase_idx]}" state="{green_states[str(phase_idx)]}"/>'
            )
            tll_lines.append(
                f'        <phase duration="{YELLOW_DURATION}" state="{yellow_states[str(phase_idx)]}"/>'
            )
            tll_lines.append(
                f'        <phase duration="{ALL_RED_DURATION}" state="{all_red}"/>'
            )
        tll_lines.append('    </tlLogic>')

        tls_metadata[jid] = {
            "num_links": n_links,
            "green_states": green_states,
            "yellow_states": yellow_states,
            "all_red": all_red,
            "sumo_phase_indices": {"0": 0, "1": 3, "2": 6, "3": 9},
            "links": link_info,
        }

    tll_lines.append('</tlLogics>')
    tll_path = tmp_dir / "grid.tll.xml"
    tll_path.write_text("\n".join(tll_lines) + "\n", encoding="utf-8")

    final_net = sumo_net_dir / "grid_2x3.net.xml"
    subprocess.run(
        [
            netconvert,
            "-s", initial_net.relative_to(ROOT).as_posix(),
            "-i", tll_path.relative_to(ROOT).as_posix(),
            "-o", final_net.relative_to(ROOT).as_posix(),
            "--lefthand",
            "--no-turnarounds",
        ],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )

    # Final verification on compiled network
    verified_net = sumolib.net.readNet(str(final_net))
    if len(verified_net.getTrafficLights()) != 6:
        raise RuntimeError(f"Expected 6 traffic lights, got {len(verified_net.getTrafficLights())}")
    for jid, meta in tls_metadata.items():
        for phase_idx_str, g_state in meta["green_states"].items():
            _verify_no_conflicts(final_net, jid, g_state, int(phase_idx_str))

    phases_json = sumo_net_dir / "tls_phases.json"
    phases_json.write_text(
        json.dumps(
            {
                "junctions": list(sorted(JUNCTIONS.keys())),
                "neighbors": NEIGHBORS,
                "phase_names": {
                    "0": "EW_through_left",
                    "1": "NS_through_left",
                    "2": "EW_protected_right",
                    "3": "NS_protected_right",
                },
                "tls": tls_metadata,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"Built {final_net} and {phases_json} successfully (6 TLS, conflict-free).")
    return final_net, phases_json


if __name__ == "__main__":
    build_network()
