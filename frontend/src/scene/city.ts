import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type {
  NetworkPayload,
  QualityPreset,
  SignalState,
  TlsLinkInfo,
} from "../types";

export interface CityBuildResult {
  root: THREE.Group;
  updateSignals: (signals: Record<string, SignalState>) => void;
  updateAmbulanceRoutes: (routes: Record<string, string[]>) => void;
  pulseEffects: (nowMs: number) => void;
  setQuality: (preset: QualityPreset) => void;
  dispose: () => void;
}

interface Segment2D {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  halfW: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function distPointToSegSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const c1 = vx * wx + vz * wz;
  if (c1 <= 0) return wx * wx + wz * wz;
  const c2 = vx * vx + vz * vz;
  if (c2 <= c1) {
    const dx = px - bx;
    const dz = pz - bz;
    return dx * dx + dz * dz;
  }
  const b = c1 / c2;
  const projX = ax + b * vx;
  const projZ = az + b * vz;
  const dx = px - projX;
  const dz = pz - projZ;
  return dx * dx + dz * dz;
}

function makeRibbonGeometry(
  points: [number, number][],
  width: number,
  y: number
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const halfW = width * 0.5;
  const positions: number[] = [];
  const normals: number[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const ax = points[i][0];
    const az = -points[i][1];
    const bx = points[i + 1][0];
    const bz = -points[i + 1][1];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) continue;
    const ux = dx / len;
    const uz = dz / len;
    // Left normal in XZ when facing (ux, 0, uz): (uz, 0, -ux)
    const lx = uz * halfW;
    const lz = -ux * halfW;

    const l0x = ax + lx;
    const l0z = az + lz;
    const r0x = ax - lx;
    const r0z = az - lz;
    const l1x = bx + lx;
    const l1z = bz + lz;
    const r1x = bx - lx;
    const r1z = bz - lz;

    // Two CCW triangles with +Y normal
    positions.push(
      l0x, y, l0z,
      r0x, y, r0z,
      l1x, y, l1z,
      r0x, y, r0z,
      r1x, y, r1z,
      l1x, y, l1z
    );
    for (let k = 0; k < 6; k++) normals.push(0, 1, 0);
  }

  if (positions.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  return geom;
}

function makeQuadXZ(
  cx: number,
  cz: number,
  dirX: number,
  dirZ: number,
  lengthAlong: number,
  widthAcross: number,
  y: number
): THREE.BufferGeometry {
  const halfL = lengthAlong * 0.5;
  const halfW = widthAcross * 0.5;
  const lx = dirZ * halfW;
  const lz = -dirX * halfW;
  const fx = dirX * halfL;
  const fz = dirZ * halfL;

  const p0x = cx - fx + lx;
  const p0z = cz - fz + lz;
  const p1x = cx - fx - lx;
  const p1z = cz - fz - lz;
  const p2x = cx + fx + lx;
  const p2z = cz + fz + lz;
  const p3x = cx + fx - lx;
  const p3z = cz + fz - lz;

  const positions = new Float32Array([
    p0x, y, p0z,
    p1x, y, p1z,
    p2x, y, p2z,
    p1x, y, p1z,
    p3x, y, p3z,
    p2x, y, p2z,
  ]);
  const normals = new Float32Array([
    0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0,
  ]);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  return geom;
}

function toColoredNonIndexed(
  geom: THREE.BufferGeometry,
  colorHex: number
): THREE.BufferGeometry {
  const nonIdx = geom.index ? geom.toNonIndexed() : geom.clone();
  if (!nonIdx.getAttribute("normal")) {
    nonIdx.computeVertexNormals();
  }
  if (nonIdx.getAttribute("uv")) {
    nonIdx.deleteAttribute("uv");
  }
  const count = nonIdx.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color(colorHex);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  nonIdx.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return nonIdx;
}

export function buildCityScene(network: NetworkPayload): CityBuildResult {
  const root = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(obj: T): T => {
    disposables.push(obj);
    return obj;
  };

  const cx = network.bounds.center[0];
  const cz = -network.bounds.center[1];
  const spanX = network.bounds.max_x - network.bounds.min_x;
  const spanZ = network.bounds.max_y - network.bounds.min_y;

  // 1. Ground plane
  const groundGeom = track(new THREE.PlaneGeometry(spanX + 800, spanZ + 800));
  groundGeom.rotateX(-Math.PI / 2);
  const groundMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x26312a,
      roughness: 0.96,
      metalness: 0.0,
    })
  );
  const groundMesh = new THREE.Mesh(groundGeom, groundMat);
  groundMesh.position.set(cx, -0.05, cz);
  groundMesh.receiveShadow = true;
  root.add(groundMesh);

  // Build spatial collision structures from /network shapes
  const roadSegments: Segment2D[] = [];
  const junctionZones: Array<{ x: number; z: number; r: number }> = [];

  const sidewalkGeoms: THREE.BufferGeometry[] = [];
  const asphaltGeoms: THREE.BufferGeometry[] = [];
  const whiteMarkGeoms: THREE.BufferGeometry[] = [];
  const yellowMarkGeoms: THREE.BufferGeometry[] = [];

  // Group lanes by edge_id for clean lane dividers and median lines
  const lanesByEdge = new Map<string, typeof network.lanes>();
  for (const lane of network.lanes) {
    const arr = lanesByEdge.get(lane.edge_id) ?? [];
    arr.push(lane);
    lanesByEdge.set(lane.edge_id, arr);

    for (let i = 0; i < lane.shape.length - 1; i++) {
      roadSegments.push({
        ax: lane.shape[i][0],
        az: -lane.shape[i][1],
        bx: lane.shape[i + 1][0],
        bz: -lane.shape[i + 1][1],
        halfW: lane.width * 0.5,
      });
    }

    const laneGeom = makeRibbonGeometry(lane.shape, lane.width + 0.08, 0.0);
    if (laneGeom) asphaltGeoms.push(laneGeom);

    const apronGeom = makeRibbonGeometry(lane.shape, lane.width + 5.2, -0.025);
    if (apronGeom) sidewalkGeoms.push(apronGeom);
  }

  // Junction polygons (asphalt)
  for (const jn of network.junctions) {
    let maxR = 8;
    const jx = jn.coord[0];
    const jz = -jn.coord[1];
    const shape = new THREE.Shape();
    jn.shape.forEach(([x, y], idx) => {
      if (idx === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
      const r = Math.hypot(x - jx, -y - jz);
      if (r > maxR) maxR = r;
    });
    shape.closePath();
    junctionZones.push({ x: jx, z: jz, r: maxR });

    const jGeom = new THREE.ShapeGeometry(shape);
    jGeom.rotateX(-Math.PI / 2);
    jGeom.translate(0, 0.002, 0);
    if (jGeom.getAttribute("uv")) jGeom.deleteAttribute("uv");
    asphaltGeoms.push(jGeom.toNonIndexed());
  }

  // Lane markings, stop lines, crosswalks from /network shapes
  for (const edgeLanes of lanesByEdge.values()) {
    edgeLanes.sort((a, b) => a.index - b.index);
    const maxLaneIdx = edgeLanes.length - 1;

    for (let li = 0; li < edgeLanes.length; li++) {
      const lane = edgeLanes[li];
      if (lane.shape.length < 2) continue;

      const pStart = lane.shape[0];
      const pEnd = lane.shape[lane.shape.length - 1];
      const ax = pStart[0];
      const az = -pStart[1];
      const bx = pEnd[0];
      const bz = -pEnd[1];
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 1.0) continue;
      const ux = dx / len;
      const uz = dz / len;
      // Left normal = (uz, -ux), Right normal = (-uz, ux)
      const lx = uz;
      const lz = -ux;

      // Dashed white divider between adjacent same-direction lanes (on right boundary of lane li < max)
      if (li < maxLaneIdx) {
        const dashLen = 3.0;
        const gapLen = 4.0;
        for (let d = 4.0; d < len - 6.0; d += dashLen + gapLen) {
          const midD = d + dashLen * 0.5;
          const mx = ax + ux * midD - lx * (lane.width * 0.5);
          const mz = az + uz * midD - lz * (lane.width * 0.5);
          whiteMarkGeoms.push(
            makeQuadXZ(mx, mz, ux, uz, dashLen, 0.14, 0.012)
          );
        }
      }

      // Solid yellow median line on the rightmost boundary (left-hand traffic!)
      if (li === maxLaneIdx) {
        const mx = (ax + bx) * 0.5 - lx * (lane.width * 0.5 - 0.08);
        const mz = (az + bz) * 0.5 - lz * (lane.width * 0.5 - 0.08);
        yellowMarkGeoms.push(makeQuadXZ(mx, mz, ux, uz, len, 0.16, 0.013));
      }

      // Stop line + crosswalk on incoming lanes to TLS junctions
      if (lane.is_incoming_to_tls) {
        const stopX = bx - ux * 0.45;
        const stopZ = bz - uz * 0.45;
        whiteMarkGeoms.push(
          makeQuadXZ(stopX, stopZ, ux, uz, 0.45, lane.width - 0.35, 0.015)
        );
        // Crosswalk stripes just downstream of stop bar (in junction apron)
        const cwCenterX = bx + ux * 1.4;
        const cwCenterZ = bz + uz * 1.4;
        const stripeCount = 3;
        const stepW = lane.width / stripeCount;
        for (let s = 0; s < stripeCount; s++) {
          const offset = (s - (stripeCount - 1) * 0.5) * stepW;
          whiteMarkGeoms.push(
            makeQuadXZ(
              cwCenterX + lx * offset,
              cwCenterZ + lz * offset,
              ux,
              uz,
              2.1,
              0.42,
              0.014
            )
          );
        }
      }
    }
  }

  const addMergedLayer = (
    geoms: THREE.BufferGeometry[],
    color: number,
    roughness: number,
    receiveShadow: boolean,
    targetGroup: THREE.Group = root
  ) => {
    if (geoms.length === 0) return null;
    const normalized = geoms.map((g) => (g.index ? g.toNonIndexed() : g));
    const merged = track(mergeGeometries(normalized, false));
    for (const g of geoms) g.dispose();
    const mat = track(
      new THREE.MeshStandardMaterial({
        color,
        roughness,
        metalness: 0.05,
      })
    );
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = receiveShadow;
    targetGroup.add(mesh);
    return mesh;
  };

  const footpathGroup = new THREE.Group();
  root.add(footpathGroup);
  addMergedLayer(sidewalkGeoms, 0x646b75, 0.92, true, footpathGroup);
  addMergedLayer(asphaltGeoms, 0x242933, 0.88, true, root);
  addMergedLayer(whiteMarkGeoms, 0xe2e8f0, 0.75, false, root);
  addMergedLayer(yellowMarkGeoms, 0xfacc15, 0.75, false, root);

  // 1b. Pre-built ambulance route tint overlays per edge_id (zero per-tick allocations)
  const routeHighlightGroup = new THREE.Group();
  root.add(routeHighlightGroup);
  const routeHighlightMat = track(
    new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    })
  );
  const edgeRouteMeshes = new Map<string, THREE.Mesh>();
  for (const [edgeId, edgeLanes] of lanesByEdge.entries()) {
    const parts: THREE.BufferGeometry[] = [];
    for (const lane of edgeLanes) {
      const g = makeRibbonGeometry(lane.shape, lane.width * 0.92, 0.032);
      if (g) parts.push(g);
    }
    if (parts.length === 0) continue;
    const merged = track(mergeGeometries(parts, false));
    for (const p of parts) p.dispose();
    const mesh = new THREE.Mesh(merged, routeHighlightMat);
    mesh.visible = false;
    routeHighlightGroup.add(mesh);
    edgeRouteMeshes.set(edgeId, mesh);
  }

  // 2. Traffic Signal Poles & Per-Link Lamps (including right-turn arrows)
  const poleGeoms: THREE.BufferGeometry[] = [];
  const housingGeoms: THREE.BufferGeometry[] = [];

  const greenLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0x4ade80,
      emissive: 0x22c55e,
      emissiveIntensity: 2.2,
      roughness: 0.25,
      side: THREE.DoubleSide,
    })
  );
  const yellowLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xf59e0b,
      emissiveIntensity: 2.2,
      roughness: 0.25,
      side: THREE.DoubleSide,
    })
  );
  const redLampMat = track(
    new THREE.MeshStandardMaterial({
      color: 0xf87171,
      emissive: 0xef4444,
      emissiveIntensity: 2.2,
      roughness: 0.25,
      side: THREE.DoubleSide,
    })
  );

  // Build arrow geometry (pointing +X in local space -> right turn in driver view) and disc geometry
  const discGeom = track(new THREE.CircleGeometry(0.34, 16));
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(-0.26, -0.10);
  arrowShape.lineTo(0.06, -0.10);
  arrowShape.lineTo(0.06, -0.24);
  arrowShape.lineTo(0.30, 0.0);
  arrowShape.lineTo(0.06, 0.24);
  arrowShape.lineTo(0.06, 0.10);
  arrowShape.lineTo(-0.26, 0.10);
  arrowShape.closePath();
  const arrowGeom = track(new THREE.ShapeGeometry(arrowShape));

  const lampRefs: Array<{
    jid: string;
    index: number;
    mesh: THREE.Mesh;
  }> = [];

  for (const jid of network.junctions_order) {
    const links: TlsLinkInfo[] = network.tls_links[jid] ?? [];

    // Group by incoming edge (strip _laneIdx) to place one gantry pole per approach curb
    const byApproach = new Map<string, TlsLinkInfo[]>();
    for (const link of links) {
      const edgeId = link.from_lane.replace(/_\d+$/, "");
      const arr = byApproach.get(edgeId) ?? [];
      arr.push(link);
      byApproach.set(edgeId, arr);
    }

    for (const appLinks of byApproach.values()) {
      // Sort links from curb (lane 0) to median (lane 2)
      appLinks.sort((a, b) => a.from_lane.localeCompare(b.from_lane));
      const curbLink = appLinks[0];
      const ux = curbLink.dir_vec[0];
      const uz = -curbLink.dir_vec[1];
      const lx = uz;
      const lz = -ux;

      // Curb post sits just left of lane 0 behind the stop line
      const postX = curbLink.stop_pos[0] - ux * 1.4 + lx * (curbLink.lane_width * 0.5 + 1.1);
      const postZ = -curbLink.stop_pos[1] - uz * 1.4 + lz * (curbLink.lane_width * 0.5 + 1.1);

      const post = new THREE.CylinderGeometry(0.14, 0.17, 5.8, 8);
      post.translate(postX, 2.9, postZ);
      poleGeoms.push(post.toNonIndexed());

      // Cantilever arm reaching across all 3 approach lanes (toward -left)
      const armSpan = curbLink.lane_width * 3.0 + 1.0;
      const armCx = postX - lx * (armSpan * 0.5);
      const armCz = postZ - lz * (armSpan * 0.5);
      const arm = new THREE.BoxGeometry(armSpan, 0.16, 0.16);
      const yaw = Math.atan2(ux, uz);
      arm.rotateY(yaw);
      arm.translate(armCx, 5.6, armCz);
      poleGeoms.push(arm.toNonIndexed());

      // Per-link signal head + individual lamp mapped to state[link.index]
      const laneOffsets = new Map<string, number>();
      for (const link of appLinks) {
        const laneCount = laneOffsets.get(link.from_lane) ?? 0;
        laneOffsets.set(link.from_lane, laneCount + 1);

        const baseX = link.stop_pos[0] - ux * 1.4;
        const baseZ = -link.stop_pos[1] - uz * 1.4;
        const lateralShift = laneCount === 0 ? 0.0 : -lx * 0.72;
        const headX = baseX + lateralShift;
        const headZ = baseZ + (laneCount === 0 ? 0.0 : -lz * 0.72);
        const headY = link.direction === "r" ? 4.85 : 5.3;

        const box = new THREE.BoxGeometry(0.76, 0.76, 0.34);
        box.rotateY(yaw);
        box.translate(headX, headY, headZ);
        housingGeoms.push(box.toNonIndexed());

        const lampGeom = link.direction === "r" ? arrowGeom : discGeom;
        // Front lamp facing oncoming drivers (-ux, 0, -uz)
        const lampFront = new THREE.Mesh(lampGeom, redLampMat);
        lampFront.position.set(headX - ux * 0.20, headY, headZ - uz * 0.20);
        lampFront.rotation.y = Math.atan2(-ux, -uz);
        root.add(lampFront);
        lampRefs.push({ jid, index: link.index, mesh: lampFront });

        // Rear repeater lamp so camera views from behind the stop line also see signal state
        const lampBack = new THREE.Mesh(lampGeom, redLampMat);
        lampBack.position.set(headX + ux * 0.20, headY, headZ + uz * 0.20);
        lampBack.rotation.y = Math.atan2(ux, uz);
        root.add(lampBack);
        lampRefs.push({ jid, index: link.index, mesh: lampBack });
      }
    }
  }

  addMergedLayer(poleGeoms, 0x475569, 0.55, false, root);
  addMergedLayer(housingGeoms, 0x0f172a, 0.6, false, root);

  // 3. Seeded Scenery: Buildings & Trees strictly off road/junction polygons
  const buildingsGroup = new THREE.Group();
  const treesGroup = new THREE.Group();
  root.add(buildingsGroup);
  root.add(treesGroup);

  const isOffRoad = (px: number, pz: number, clearance: number): boolean => {
    for (const jz of junctionZones) {
      if (Math.hypot(px - jz.x, pz - jz.z) < jz.r + clearance) {
        return false;
      }
    }
    for (const seg of roadSegments) {
      const lim = seg.halfW + clearance;
      if (distPointToSegSq(px, pz, seg.ax, seg.az, seg.bx, seg.bz) < lim * lim) {
        return false;
      }
    }
    return true;
  };

  const rng = mulberry32(202603);
  const buildingPalette = [0x64748b, 0x7c8a99, 0x8b7e74, 0x5b6b7c, 0x78716c, 0x6b7f82];
  const buildingParts: THREE.BufferGeometry[] = [];
  const treeParts: THREE.BufferGeometry[] = [];

  const minX = network.bounds.min_x + 25;
  const maxX = network.bounds.max_x - 25;
  const minZ = -network.bounds.max_y + 25;
  const maxZ = -network.bounds.min_y - 25;

  for (let gx = minX; gx <= maxX; gx += 42) {
    for (let gz = minZ; gz <= maxZ; gz += 42) {
      const px = gx + (rng() - 0.5) * 14;
      const pz = gz + (rng() - 0.5) * 14;
      const bw = 16 + rng() * 14;
      const bd = 16 + rng() * 14;
      const diagClearance = Math.hypot(bw, bd) * 0.5 + 8.0;

      if (isOffRoad(px, pz, diagClearance)) {
        const bh = 12 + rng() * 34;
        const col = buildingPalette[Math.floor(rng() * buildingPalette.length)];
        const bGeom = new THREE.BoxGeometry(bw, bh, bd);
        bGeom.translate(px, bh * 0.5, pz);
        buildingParts.push(toColoredNonIndexed(bGeom, col));
        bGeom.dispose();

        // Small rooftop mechanical unit on taller buildings
        if (bh > 24) {
          const cap = new THREE.BoxGeometry(bw * 0.42, 2.5, bd * 0.42);
          cap.translate(px, bh + 1.25, pz);
          buildingParts.push(toColoredNonIndexed(cap, 0x334155));
          cap.dispose();
        }
      } else if (isOffRoad(px, pz, 5.8)) {
        // Tree in clearance buffer along corridors
        const trunk = new THREE.CylinderGeometry(0.28, 0.38, 2.8, 6);
        trunk.translate(px, 1.4, pz);
        treeParts.push(toColoredNonIndexed(trunk, 0x6b4f35));
        trunk.dispose();

        const crownR = 2.2 + rng() * 1.1;
        const crown = new THREE.ConeGeometry(crownR, 5.2, 7);
        crown.translate(px, 4.9, pz);
        const greenShade = rng() > 0.5 ? 0x2f6f44 : 0x3a7d4c;
        treeParts.push(toColoredNonIndexed(crown, greenShade));
        crown.dispose();
      }
    }
  }

  if (buildingParts.length > 0) {
    const mergedB = track(mergeGeometries(buildingParts, false));
    for (const p of buildingParts) p.dispose();
    const bMat = track(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.85,
        metalness: 0.08,
      })
    );
    const bMesh = new THREE.Mesh(mergedB, bMat);
    bMesh.castShadow = true;
    bMesh.receiveShadow = true;
    buildingsGroup.add(bMesh);
  }

  if (treeParts.length > 0) {
    const mergedT = track(mergeGeometries(treeParts, false));
    for (const p of treeParts) p.dispose();
    const tMat = track(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.0,
      })
    );
    const tMesh = new THREE.Mesh(mergedT, tMat);
    tMesh.castShadow = true;
    tMesh.receiveShadow = true;
    treesGroup.add(tMesh);
  }

  const updateSignals = (signals: Record<string, SignalState>) => {
    for (const ref of lampRefs) {
      const sig = signals[ref.jid];
      if (!sig || ref.index >= sig.state.length) continue;
      const ch = sig.state[ref.index];
      if (ch === "G" || ch === "g") {
        ref.mesh.material = greenLampMat;
      } else if (ch === "y" || ch === "Y") {
        ref.mesh.material = yellowLampMat;
      } else {
        ref.mesh.material = redLampMat;
      }
    }
  };

  const setQuality = (preset: QualityPreset) => {
    if (preset === "low") {
      buildingsGroup.visible = false;
      treesGroup.visible = false;
      footpathGroup.visible = false;
    } else if (preset === "medium") {
      buildingsGroup.visible = true;
      treesGroup.visible = false;
      footpathGroup.visible = true;
    } else {
      buildingsGroup.visible = true;
      treesGroup.visible = true;
      footpathGroup.visible = true;
    }
  };

  const updateAmbulanceRoutes = (routes: Record<string, string[]>) => {
    const activeEdges = new Set<string>();
    for (const edgeList of Object.values(routes)) {
      for (const eid of edgeList) {
        activeEdges.add(eid);
      }
    }
    for (const [eid, mesh] of edgeRouteMeshes.entries()) {
      mesh.visible = activeEdges.has(eid);
    }
  };

  const pulseEffects = (nowMs: number) => {
    routeHighlightMat.opacity = 0.34 + 0.16 * Math.sin(nowMs * 0.006);
  };

  return {
    root,
    updateSignals,
    updateAmbulanceRoutes,
    pulseEffects,
    setQuality,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
