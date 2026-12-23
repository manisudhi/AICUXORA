import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { NetworkLane, NetworkPayload, QualityPreset } from "../types";
import { buildInstancedAsset, extractNormalizedParts, loadGlbCached } from "./glbUtils";
import { cleanPolylineXZ, samplePolyline } from "./roadGeometry";

export interface StreetLifeController {
  root: THREE.Group;
  setQuality: (preset: QualityPreset) => void;
  dispose: () => void;
}

interface PlacementTransform {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale?: number;
}

const SHOP_SIGNS: Array<{ en: string; regional: string; bg: string; fg: string }> = [
  { en: "SHARMA KIRANA", regional: "शर्मा किराना स्टोर", bg: "#1d4ed8", fg: "#fef08a" },
  { en: "BALAJI MEDICALS", regional: "ஸ்ரீ பாலாஜி மருந்தகம்", bg: "#dc2626", fg: "#ffffff" },
  { en: "DECCAN BAKERY", regional: "డెక్కన్ బేకరీ", bg: "#b45309", fg: "#fef9c3" },
  { en: "LAXMI TEXTILES", regional: "ಲಕ್ಷ್ಮಿ ಟೆಕ್ಸ್‌ಟೈಲ್ಸ್", bg: "#047857", fg: "#fde047" },
  { en: "UDUPI DARSHINI", regional: "ಉಡುಪಿ ದರ್ಶಿನಿ", bg: "#7c2d12", fg: "#fde68a" },
  { en: "ANAND BOOKS", regional: "आनंद पुस्तक भंडार", bg: "#0f766e", fg: "#f8fafc" },
  { en: "METRO MOBILES", regional: "மெட்ரோ மொபைல்ஸ்", bg: "#312e81", fg: "#38bdf8" },
  { en: "ROYAL TIFFINS", regional: "రాయల్ టిఫిన్ సెంటర్", bg: "#831843", fg: "#fef08a" },
];

function createSignboardAtlasTexture(track: <T extends { dispose: () => void }>(obj: T) => T): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  const cols = 2;
  const rows = 4;
  const cw = canvas.width / cols;
  const ch = canvas.height / rows;

  SHOP_SIGNS.forEach((sign, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x0 = col * cw;
    const y0 = row * ch;

    ctx.fillStyle = sign.bg;
    ctx.fillRect(x0, y0, cw, ch);
    ctx.strokeStyle = sign.fg;
    ctx.lineWidth = 6;
    ctx.strokeRect(x0 + 8, y0 + 8, cw - 16, ch - 16);

    ctx.fillStyle = sign.fg;
    ctx.textAlign = "center";
    ctx.font = "bold 38px sans-serif";
    ctx.fillText(sign.en, x0 + cw * 0.5, y0 + ch * 0.44);

    ctx.font = "bold 28px sans-serif";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(sign.regional, x0 + cw * 0.5, y0 + ch * 0.76);
  });

  const tex = track(new THREE.CanvasTexture(canvas));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function addColoredBox(
  target: THREE.BufferGeometry[],
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rotY: number,
  colorHex: number,
  uvTile?: [number, number]
): void {
  const box = new THREE.BoxGeometry(w, h, d);
  if (uvTile) {
    const uv = box.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * uvTile[0], uv.getY(i) * uvTile[1]);
    }
  } else if (box.getAttribute("uv")) {
    box.deleteAttribute("uv");
  }
  if (rotY !== 0) box.rotateY(rotY);
  box.translate(x, y, z);
  const nonIdx = box.toNonIndexed();
  box.dispose();
  const count = nonIdx.getAttribute("position").count;
  const cols = new Float32Array(count * 3);
  const c = new THREE.Color(colorHex);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  nonIdx.setAttribute("color", new THREE.BufferAttribute(cols, 3));
  target.push(nonIdx);
}

function addSignQuad(
  target: THREE.BufferGeometry[],
  w: number,
  h: number,
  x: number,
  y: number,
  z: number,
  rotY: number,
  signIdx: number
): void {
  const plane = new THREE.PlaneGeometry(w, h);
  const col = signIdx % 2;
  const row = Math.floor(signIdx / 2) % 4;
  const u0 = col * 0.5 + 0.01;
  const u1 = col * 0.5 + 0.49;
  const v1 = 1.0 - row * 0.25 - 0.01;
  const v0 = 1.0 - (row + 1) * 0.25 + 0.01;
  const uv = plane.getAttribute("uv");
  // PlaneGeometry has 4 vertices: top-left, top-right, bottom-left, bottom-right
  uv.setXY(0, u0, v1);
  uv.setXY(1, u1, v1);
  uv.setXY(2, u0, v0);
  uv.setXY(3, u1, v0);

  if (rotY !== 0) plane.rotateY(rotY);
  plane.translate(x, y, z);
  target.push(plane.toNonIndexed());
  plane.dispose();
}

export function buildIndianStreetLife(
  network: NetworkPayload,
  lanesByEdge: Map<string, NetworkLane[]>,
  isOffRoad: (px: number, pz: number, clearance: number) => boolean,
  plasterTex: { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap: THREE.Texture },
  rng: () => number,
  track: <T extends { dispose: () => void }>(obj: T) => T
): StreetLifeController {
  const root = new THREE.Group();
  const buildingsGroup = new THREE.Group();
  const treesGroup = new THREE.Group();
  const landmarksGroup = new THREE.Group();
  const streetPropsGroup = new THREE.Group(); // streetlamps, bus shelters (Medium & High)
  const highDetailGroup = new THREE.Group(); // utility poles/wires, stalls, hoardings, parked bikes, pedestrians (High)

  root.add(buildingsGroup, treesGroup, landmarksGroup, streetPropsGroup, highDetailGroup);

  const junctionCenters = new Map<string, { x: number; z: number }>();
  for (const jn of network.junctions) {
    if (jn.is_tls) junctionCenters.set(jn.id, { x: jn.coord[0], z: -jn.coord[1] });
  }
  const nearJunctionCenter = (x: number, z: number, radius: number): boolean => {
    for (const c of junctionCenters.values()) {
      if (Math.hypot(x - c.x, z - c.z) < radius) return true;
    }
    return false;
  };

  const facadeGeoms: THREE.BufferGeometry[] = [];
  const windowGeoms: THREE.BufferGeometry[] = [];
  const trimGeoms: THREE.BufferGeometry[] = [];
  const awningGeoms: THREE.BufferGeometry[] = [];
  const signboardGeoms: THREE.BufferGeometry[] = [];
  const wirePositions: number[] = [];
  const pedestrianGeoms: THREE.BufferGeometry[] = [];

  const treeBanyanPts: PlacementTransform[] = [];
  const treeNeemPts: PlacementTransform[] = [];
  const treePalmPts: PlacementTransform[] = [];
  const lampPts: PlacementTransform[] = [];
  const polePts: PlacementTransform[] = [];
  const shelterPts: PlacementTransform[] = [];
  const teaStallPts: PlacementTransform[] = [];
  const marketStallPts: PlacementTransform[] = [];
  const billboardPts: PlacementTransform[] = [];
  const shophousePts: PlacementTransform[] = [];
  const apartmentPts: PlacementTransform[] = [];
  const parkedBikePts: PlacementTransform[] = [];

  const facadePalette = [
    0xcbb79f,
    0xd8d0c1,
    0xb87e66,
    0x9aa3ad,
    0x9cad9e,
    0xc7c1b5,
    0xc8a77b,
  ];
  const awningPalette = [0x1e40af, 0x9a3412, 0x065f46, 0x991b1b, 0x92400e];
  const shirtPalette = [0xe11d48, 0x2563eb, 0xf59e0b, 0x059669, 0xf8fafc, 0x7c3aed];

  const addDetailedBuildingMass = (
    bx: number,
    bz: number,
    bw: number,
    bd: number,
    floors: number,
    rotY: number,
    bodyCol: number
  ) => {
    const floorH = 3.2;
    const bh = floors * floorH;

    addColoredBox(
      trimGeoms,
      bw + 0.3,
      0.75,
      bd + 0.3,
      bx,
      0.375,
      bz,
      rotY,
      0x646a73
    );

    addColoredBox(
      facadeGeoms,
      bw,
      bh,
      bd,
      bx,
      bh * 0.5,
      bz,
      rotY,
      bodyCol,
      [Math.max(1, Math.round(bw / 6)), Math.max(1, Math.round(bh / 6))]
    );

    const bandStep = floors > 6 ? 2 : 1;
    for (let fl = 1; fl < floors; fl += bandStep) {
      const fy = fl * floorH;
      addColoredBox(
        trimGeoms,
        bw + 0.34,
        0.22,
        bd + 0.34,
        bx,
        fy,
        bz,
        rotY,
        0x78736a
      );
      addColoredBox(
        windowGeoms,
        bw + 0.08,
        1.05,
        bd - 1.1,
        bx,
        fy + floorH * 0.48,
        bz,
        rotY,
        0x1e293b
      );
      addColoredBox(
        windowGeoms,
        bw - 1.1,
        1.05,
        bd + 0.08,
        bx,
        fy + floorH * 0.48,
        bz,
        rotY,
        0x273549
      );
    }

    const parapetH = 0.65;
    const parapetT = 0.38;
    const cosR = Math.cos(rotY);
    const sinR = Math.sin(rotY);
    const placeLocal = (lx: number, ly: number, lz: number, pw: number, ph: number, pd: number, col: number) => {
      const wx = bx + lx * cosR + lz * sinR;
      const wz = bz - lx * sinR + lz * cosR;
      addColoredBox(trimGeoms, pw, ph, pd, wx, ly, wz, rotY, col);
    };
    placeLocal(0, bh + parapetH * 0.5, bd * 0.5 - parapetT * 0.5, bw, parapetH, parapetT, 0x8c877e);
    placeLocal(0, bh + parapetH * 0.5, -bd * 0.5 + parapetT * 0.5, bw, parapetH, parapetT, 0x8c877e);
    placeLocal(bw * 0.5 - parapetT * 0.5, bh + parapetH * 0.5, 0, parapetT, parapetH, bd - parapetT * 2, 0x8c877e);
    placeLocal(-bw * 0.5 + parapetT * 0.5, bh + parapetH * 0.5, 0, parapetT, parapetH, bd - parapetT * 2, 0x8c877e);
    placeLocal(bw * 0.14, bh + 0.9, -bd * 0.14, Math.min(3.4, bw * 0.3), 1.8, Math.min(3.0, bd * 0.3), 0x6b7280);
  };

  let lastPaletteIdx = -1;
  const placedBuildings: Array<{ x: number; z: number; r: number }> = [];
  const clearOfBuildings = (x: number, z: number, r: number): boolean => {
    for (const b of placedBuildings) {
      if (Math.hypot(x - b.x, z - b.z) < r + b.r) return false;
    }
    return true;
  };

  // 1. Corridor-aligned modular buildings, streetlamps, utility poles+wires, stalls, trees & parked scooters
  for (const edgeLanes of lanesByEdge.values()) {
    edgeLanes.sort((a, b) => a.index - b.index);
    const curbLane = edgeLanes[0];
    if (!curbLane || curbLane.shape.length < 2) continue;

    const cleanPts = cleanPolylineXZ(curbLane.shape);
    if (cleanPts.length < 2) continue;
    const sampler = samplePolyline(cleanPts);

    // Streetlamps & utility poles along footpath outer edge (avoiding last 32m near stop lines/signals)
    const poleCoords: Array<{ x: number; z: number }> = [];
    for (let s = 26.0; s < sampler.totalLength - 32.0; s += 34.0) {
      const pt = sampler.at(s);
      const curbOff = curbLane.width * 0.5 + 1.25;
      const sx = pt.x + pt.lx * curbOff;
      const sz = pt.z + pt.lz * curbOff;
      if (nearJunctionCenter(sx, sz, 34.0)) continue;

      const faceRoadRot = Math.atan2(-pt.lx, -pt.lz);
      lampPts.push({ x: sx, y: 0.08, z: sz, rotY: faceRoadRot });

      // Utility pole 2.2m back on footpath outer edge (oriented perpendicular to road for wires)
      const px = pt.x + pt.lx * (curbOff + 2.1);
      const pz = pt.z + pt.lz * (curbOff + 2.1);
      if (!nearJunctionCenter(px, pz, 38.0)) {
        polePts.push({ x: px, y: 0.08, z: pz, rotY: Math.atan2(pt.ux, pt.uz) });
        poleCoords.push({ x: px, z: pz });
      }

      // Parked two-wheelers on footpath apron (away from carriageway!)
      if (rng() < 0.45 && !nearJunctionCenter(sx, sz, 38.0)) {
        parkedBikePts.push({
          x: pt.x + pt.lx * (curbOff + 0.8),
          y: 0.08,
          z: pt.z + pt.lz * (curbOff + 0.8),
          rotY: Math.atan2(pt.ux, pt.uz) + (rng() - 0.5) * 0.5,
        });
      }

      // Footpath pedestrians (decoration only)
      if (rng() < 0.65) {
        const pedX = pt.x + pt.lx * (curbOff + 0.9 + rng() * 0.6);
        const pedZ = pt.z + pt.lz * (curbOff + 0.9 + rng() * 0.6);
        const shirtCol = shirtPalette[Math.floor(rng() * shirtPalette.length)];
        addColoredBox(pedestrianGeoms, 0.36, 0.72, 0.24, pedX, 1.05, pedZ, faceRoadRot, shirtCol);
        addColoredBox(pedestrianGeoms, 0.32, 0.68, 0.22, pedX, 0.42, pedZ, faceRoadRot, 0x1e293b);
        addColoredBox(pedestrianGeoms, 0.22, 0.22, 0.22, pedX, 1.54, pedZ, faceRoadRot, 0xd4a373);
      }
    }

    // Sagging overhead utility wires between consecutive poles along the curve
    for (let i = 0; i < poleCoords.length - 1; i++) {
      const a = poleCoords[i];
      const b = poleCoords[i + 1];
      if (Math.hypot(b.x - a.x, b.z - a.z) > 48.0) continue;
      for (const wireY of [5.8, 6.25]) {
        const segs = 6;
        for (let k = 0; k < segs; k++) {
          const t0 = k / segs;
          const t1 = (k + 1) / segs;
          const sag0 = 0.65 * Math.sin(Math.PI * t0);
          const sag1 = 0.65 * Math.sin(Math.PI * t1);
          wirePositions.push(
            a.x + (b.x - a.x) * t0, wireY - sag0, a.z + (b.z - a.z) * t0,
            a.x + (b.x - a.x) * t1, wireY - sag1, a.z + (b.z - a.z) * t1
          );
        }
      }
    }

    // Curve-following Indian shopfronts & mid-rise buildings lining both sides
    for (let s = 32.0; s < sampler.totalLength - 34.0; s += 24.0 + rng() * 6.0) {
      const pt = sampler.at(s);
      const bw = 11.0 + rng() * 7.5;
      const bd = 9.5 + rng() * 5.0;
      const setback = curbLane.width * 0.5 + 5.8 + bd * 0.5 + rng() * 4.5;
      const bx = pt.x + pt.lx * setback;
      const bz = pt.z + pt.lz * setback;
      const clearR = Math.hypot(bw, bd) * 0.5 + 3.8;

      if (nearJunctionCenter(bx, bz, 40.0)) continue;
      if (!isOffRoad(bx, bz, clearR) || !clearOfBuildings(bx, bz, clearR * 0.85)) continue;
      placedBuildings.push({ x: bx, z: bz, r: clearR * 0.82 });

      // Face the road (-lx, -lz)
      const rotY = Math.atan2(-pt.lx, -pt.lz);
      const fx = -pt.lx;
      const fz = -pt.lz;

      // Occasional downloaded shophouse/apartment GLB mixed along corridors
      const glbRoll = rng();
      if (glbRoll < 0.14) {
        shophousePts.push({ x: bx, y: 0.0, z: bz, rotY, scale: 1.0 });
        continue;
      } else if (glbRoll < 0.24) {
        apartmentPts.push({ x: bx, y: 0.0, z: bz, rotY, scale: 1.0 });
        continue;
      }

      // Mostly 2-6 floors (7m - 20m), occasional tower (26m - 36m)
      const floors = rng() < 0.14 ? 8 + Math.floor(rng() * 4) : 2 + Math.floor(rng() * 5);
      const bh = floors * 3.2;

      let pIdx = Math.floor(rng() * facadePalette.length);
      if (pIdx === lastPaletteIdx) pIdx = (pIdx + 1) % facadePalette.length;
      lastPaletteIdx = pIdx;
      const bodyCol = facadePalette[pIdx];

      addDetailedBuildingMass(bx, bz, bw, bd, floors, rotY, bodyCol);

      const frontDist = bd * 0.5 + 0.08;
      if (floors <= 6) {
        addColoredBox(
          trimGeoms,
          bw * 0.78,
          2.2,
          0.14,
          bx + fx * frontDist,
          1.2,
          bz + fz * frontDist,
          rotY,
          0x475569
        );
        const awnCol = awningPalette[Math.floor(rng() * awningPalette.length)];
        addColoredBox(
          awningGeoms,
          bw * 0.84,
          0.16,
          1.5,
          bx + fx * (frontDist + 0.65),
          2.65,
          bz + fz * (frontDist + 0.65),
          rotY,
          awnCol
        );
        addSignQuad(
          signboardGeoms,
          Math.min(bw * 0.74, 7.6),
          1.25,
          bx + fx * (frontDist + 0.10),
          3.35,
          bz + fz * (frontDist + 0.10),
          rotY,
          Math.floor(rng() * SHOP_SIGNS.length)
        );
      }

      for (let fl = 1; fl < Math.min(floors, 6); fl++) {
        const fy = fl * 3.2 + 1.1;
        addColoredBox(
          trimGeoms,
          bw * 0.62,
          0.95,
          0.85,
          bx + fx * (bd * 0.5 + 0.35),
          fy - 0.3,
          bz + fz * (bd * 0.5 + 0.35),
          rotY,
          0x334155
        );
      }

      addColoredBox(
        trimGeoms,
        1.1,
        1.2,
        1.1,
        bx - pt.ux * (bw * 0.2),
        bh + 0.6,
        bz - pt.uz * (bw * 0.2),
        rotY,
        0x475569
      );
      if (rng() < 0.75) {
        addColoredBox(
          trimGeoms,
          0.85,
          0.85,
          0.15,
          bx - pt.ux * (bw * 0.22),
          bh + 0.65,
          bz - pt.uz * (bw * 0.22),
          rotY + 0.6,
          0xcbd5e1
        );
      }
      // Rooftop clothesline posts
      if (floors <= 5 && rng() < 0.5) {
        addColoredBox(trimGeoms, 0.1, 1.4, 0.1, bx - bw * 0.25, bh + 0.7, bz, rotY, 0x64748b);
        addColoredBox(trimGeoms, 0.1, 1.4, 0.1, bx + bw * 0.25, bh + 0.7, bz, rotY, 0x64748b);
      }

      // Street-side tree in gap beside building (balanced density for 60 FPS High preset)
      const sideTreeX = bx + pt.ux * (bw * 0.5 + 3.2) + fx * (bd * 0.35);
      const sideTreeZ = bz + pt.uz * (bw * 0.5 + 3.2) + fz * (bd * 0.35);
      if (rng() < 0.58 && isOffRoad(sideTreeX, sideTreeZ, 4.0) && !nearJunctionCenter(sideTreeX, sideTreeZ, 30.0)) {
        const tRoll = rng();
        if (tRoll < 0.42) treeNeemPts.push({ x: sideTreeX, y: 0, z: sideTreeZ, rotY: rng() * Math.PI * 2 });
        else if (tRoll < 0.74) treePalmPts.push({ x: sideTreeX, y: 0, z: sideTreeZ, rotY: rng() * Math.PI * 2 });
        else treeBanyanPts.push({ x: sideTreeX, y: 0, z: sideTreeZ, rotY: rng() * Math.PI * 2 });
      }
    }
  }

  // Interior-block mid-rise infill (populates central city blocks & outer corners cleanly)
  const bMinX = network.bounds.min_x + 35;
  const bMaxX = network.bounds.max_x - 35;
  const bMinZ = -network.bounds.max_y + 35;
  const bMaxZ = -network.bounds.min_y - 35;
  for (let gx = bMinX; gx <= bMaxX; gx += 46) {
    for (let gz = bMinZ; gz <= bMaxZ; gz += 46) {
      const ix = gx + (rng() - 0.5) * 14;
      const iz = gz + (rng() - 0.5) * 14;
      const bw = 13 + rng() * 11;
      const bd = 13 + rng() * 11;
      const clearR = Math.hypot(bw, bd) * 0.5 + 6.0;
      if (nearJunctionCenter(ix, iz, 44.0)) continue;
      if (!isOffRoad(ix, iz, clearR) || !clearOfBuildings(ix, iz, clearR * 0.9)) continue;
      placedBuildings.push({ x: ix, z: iz, r: clearR * 0.85 });

      const floors = rng() < 0.12 ? 7 + Math.floor(rng() * 4) : 2 + Math.floor(rng() * 5);
      let pIdx = Math.floor(rng() * facadePalette.length);
      if (pIdx === lastPaletteIdx) pIdx = (pIdx + 1) % facadePalette.length;
      lastPaletteIdx = pIdx;
      const rotY = Math.floor(rng() * 4) * (Math.PI * 0.5);
      addDetailedBuildingMass(ix, iz, bw, bd, floors, rotY, facadePalette[pIdx]);
      if (rng() < 0.5) {
        const tx = ix + (rng() > 0.5 ? 1 : -1) * (bw * 0.5 + 4.0);
        if (isOffRoad(tx, iz, 4.0)) {
          treeNeemPts.push({ x: tx, y: 0, z: iz, rotY: rng() * Math.PI * 2 });
        }
      }
    }
  }

  // 2. Signature Junction Identities & Landmarks (all placed safely off-road & behind signal sightlines)
  const findClearLandmarkSpot = (
    jx: number,
    jz: number,
    offsets: Array<[number, number]>,
    clearance: number
  ): { x: number; z: number } | null => {
    for (const [dx, dz] of offsets) {
      const tx = jx + dx;
      const tz = jz + dz;
      if (isOffRoad(tx, tz, clearance)) return { x: tx, z: tz };
    }
    return null;
  };

  const quadOffsets = (d: number): Array<[number, number]> => [
    [d, d],
    [-d, d],
    [d, -d],
    [-d, -d],
    [d * 1.35, -d * 0.95],
    [-d * 1.35, d * 0.95],
  ];

  // J1: Vegetable market with stalls & tea stall
  const j1 = junctionCenters.get("J1");
  if (j1) {
    const spot = findClearLandmarkSpot(j1.x, j1.z, quadOffsets(34), 10.0);
    if (spot) {
      for (const [ox, oz, ry] of [
        [-4.5, -3.0, 0.4],
        [4.5, -3.0, -0.4],
        [-4.5, 4.0, 2.5],
        [4.5, 4.0, -2.5],
      ]) {
        marketStallPts.push({ x: spot.x + ox, y: 0, z: spot.z + oz, rotY: ry });
      }
      teaStallPts.push({ x: spot.x, y: 0, z: spot.z + 0.5, rotY: 0 });
    }
  }

  // J2: Temple & Bus Stand
  const j2 = junctionCenters.get("J2");
  if (j2) {
    const spot = findClearLandmarkSpot(j2.x, j2.z, quadOffsets(38), 12.0);
    if (spot) {
      void loadGlbCached("/models/buildings/temple.glb").then((gltf) => {
        const parts = extractNormalizedParts(gltf.scene, { targetHeight: 19.0 });
        const inst = buildInstancedAsset(parts, [{ x: spot.x, y: 0, z: spot.z, rotY: -Math.PI / 4 }]);
        landmarksGroup.add(inst.group);
        track(inst);
      });
    }
    const busSpot = findClearLandmarkSpot(j2.x, j2.z, [[-34, 21], [34, -21]], 4.0);
    if (busSpot) {
      shelterPts.push({ x: busSpot.x, y: 0.08, z: busSpot.z, rotY: 0 });
      teaStallPts.push({ x: busSpot.x - 5.5, y: 0.08, z: busSpot.z, rotY: 0.2 });
    }
  }

  // J3: IT offices with glass towers
  const j3 = junctionCenters.get("J3");
  if (j3) {
    const s1 = findClearLandmarkSpot(j3.x, j3.z, [[40, -40], [-40, 40]], 12.0);
    const s2 = findClearLandmarkSpot(j3.x, j3.z, [[-40, -40], [40, 40]], 12.0);
    const towerSpots = [s1, s2].filter((s): s is { x: number; z: number } => s !== null);
    if (towerSpots.length > 0) {
      void loadGlbCached("/models/buildings/office_tower.glb").then((gltf) => {
        const parts = extractNormalizedParts(gltf.scene, { targetHeight: 34.0 });
        const inst = buildInstancedAsset(
          parts,
          towerSpots.map((sp, i) => ({ x: sp.x, y: 0, z: sp.z, rotY: i * 1.1 }))
        );
        landmarksGroup.add(inst.group);
        track(inst);
      });
    }
  }

  // J4: Residential colony with compound walls
  const j4 = junctionCenters.get("J4");
  if (j4) {
    const spot = findClearLandmarkSpot(j4.x, j4.z, quadOffsets(38), 12.0);
    if (spot) {
      apartmentPts.push({ x: spot.x, y: 0, z: spot.z, rotY: 0.5, scale: 1.15 });
      // Low compound perimeter walls around J4 colony
      addColoredBox(trimGeoms, 22, 1.9, 0.5, spot.x, 0.95, spot.z - 11.5, 0, 0xd6bfa3);
      addColoredBox(trimGeoms, 22, 1.9, 0.5, spot.x, 0.95, spot.z + 11.5, 0, 0xd6bfa3);
      addColoredBox(trimGeoms, 0.5, 1.9, 22, spot.x - 11.5, 0.95, spot.z, 0, 0xd6bfa3);
      treeBanyanPts.push({ x: spot.x + 11, y: 0, z: spot.z + 9, rotY: 0.4 });
    }
  }

  // J5: Shopping street (hoardings + bus shelter + stalls)
  const j5 = junctionCenters.get("J5");
  if (j5) {
    const spot = findClearLandmarkSpot(j5.x, j5.z, quadOffsets(35), 9.0);
    if (spot) {
      billboardPts.push({ x: spot.x, y: 0, z: spot.z, rotY: -0.7 });
      shophousePts.push({ x: spot.x - 12, y: 0, z: spot.z + 6, rotY: 0.1 });
      shelterPts.push({ x: spot.x + 7, y: 0.08, z: spot.z - 6, rotY: Math.PI / 2 });
    }
  }

  // J6: Hospital and School
  const j6 = junctionCenters.get("J6");
  if (j6) {
    const hSpot = findClearLandmarkSpot(j6.x, j6.z, [[-38, -38], [38, 38]], 12.0);
    const schSpot = findClearLandmarkSpot(j6.x, j6.z, [[38, -38], [-38, 38]], 12.0);
    if (hSpot) {
      void loadGlbCached("/models/buildings/hospital.glb").then((gltf) => {
        const parts = extractNormalizedParts(gltf.scene, { targetHeight: 18.0 });
        const inst = buildInstancedAsset(parts, [{ x: hSpot.x, y: 0, z: hSpot.z, rotY: 0.3 }]);
        landmarksGroup.add(inst.group);
        track(inst);
      });
    }
    if (schSpot) {
      void loadGlbCached("/models/buildings/school.glb").then((gltf) => {
        const parts = extractNormalizedParts(gltf.scene, { targetHeight: 13.0 });
        const inst = buildInstancedAsset(parts, [{ x: schSpot.x, y: 0, z: schSpot.z, rotY: -0.4 }]);
        landmarksGroup.add(inst.group);
        track(inst);
      });
    }
  }

  // Flush merged modular geometry layers
  const mergeAndAdd = (
    geoms: THREE.BufferGeometry[],
    mat: THREE.Material,
    target: THREE.Group,
    castShadow: boolean,
    receiveShadow: boolean
  ) => {
    if (geoms.length === 0) return;
    const merged = track(mergeGeometries(geoms, false));
    for (const g of geoms) g.dispose();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    target.add(mesh);
  };

  mergeAndAdd(
    facadeGeoms,
    track(
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: plasterTex.normalMap,
        normalScale: new THREE.Vector2(0.50, 0.50),
        roughnessMap: plasterTex.roughnessMap,
        roughness: 0.86,
        metalness: 0.03,
      })
    ),
    buildingsGroup,
    true,
    true
  );

  mergeAndAdd(
    trimGeoms,
    track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.15 })),
    buildingsGroup,
    true,
    true
  );

  mergeAndAdd(
    windowGeoms,
    track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.45 })),
    buildingsGroup,
    false,
    false
  );

  mergeAndAdd(
    awningGeoms,
    track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.0 })),
    buildingsGroup,
    true,
    false
  );

  const signAtlas = createSignboardAtlasTexture(track);
  mergeAndAdd(
    signboardGeoms,
    track(
      new THREE.MeshStandardMaterial({
        map: signAtlas,
        emissiveMap: signAtlas,
        emissive: new THREE.Color(0x303030),
        roughness: 0.45,
        side: THREE.DoubleSide,
      })
    ),
    buildingsGroup,
    false,
    false
  );

  mergeAndAdd(
    pedestrianGeoms,
    track(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 })),
    highDetailGroup,
    true,
    false
  );

  if (wirePositions.length > 0) {
    const wireGeom = track(new THREE.BufferGeometry());
    wireGeom.setAttribute("position", new THREE.Float32BufferAttribute(wirePositions, 3));
    const wireMat = track(new THREE.LineBasicMaterial({ color: 0x1e293b }));
    highDetailGroup.add(new THREE.LineSegments(wireGeom, wireMat));
  }

  // Kick off async instanced GLB loads for trees, props, and recurring Indian buildings
  const spawnInstanced = (
    url: string,
    pts: PlacementTransform[],
    height: number,
    targetGroup: THREE.Group,
    castShadow = true,
    doubleSided = false
  ) => {
    if (pts.length === 0) return;
    void loadGlbCached(url)
      .then((gltf) => {
        const parts = extractNormalizedParts(gltf.scene, {
          targetHeight: height,
          doubleSided,
        });
        const inst = buildInstancedAsset(parts, pts, { castShadow, receiveShadow: true });
        targetGroup.add(inst.group);
        track(inst);
      })
      .catch((err) => {
        console.warn(`Failed loading prop GLB ${url}:`, err);
      });
  };

  spawnInstanced("/models/props/tree_banyan.glb", treeBanyanPts, 11.5, treesGroup, true, true);
  spawnInstanced("/models/props/tree_neem.glb", treeNeemPts, 10.5, treesGroup, true, true);
  spawnInstanced("/models/props/tree_palm.glb", treePalmPts, 13.0, treesGroup, true, true);
  spawnInstanced("/models/props/street_lamp.glb", lampPts, 6.2, streetPropsGroup, false);
  spawnInstanced("/models/props/bus_shelter.glb", shelterPts, 3.2, streetPropsGroup, true);
  spawnInstanced("/models/props/utility_pole.glb", polePts, 7.2, highDetailGroup, false);
  spawnInstanced("/models/props/tea_stall.glb", teaStallPts, 3.0, highDetailGroup, true);
  spawnInstanced("/models/props/market_stall.glb", marketStallPts, 2.9, highDetailGroup, true);
  spawnInstanced("/models/props/billboard.glb", billboardPts, 7.5, highDetailGroup, true);
  spawnInstanced("/models/buildings/shophouse.glb", shophousePts, 11.0, buildingsGroup, true);
  spawnInstanced("/models/buildings/apartment.glb", apartmentPts, 24.0, buildingsGroup, true);
  spawnInstanced("/models/vehicles/two_wheeler.glb", parkedBikePts, 1.15, highDetailGroup, false);

  const setQuality = (preset: QualityPreset) => {
    if (preset === "low") {
      buildingsGroup.visible = true;
      landmarksGroup.visible = false;
      treesGroup.visible = false;
      streetPropsGroup.visible = false;
      highDetailGroup.visible = false;
    } else if (preset === "medium") {
      buildingsGroup.visible = true;
      landmarksGroup.visible = true;
      treesGroup.visible = true;
      streetPropsGroup.visible = true;
      highDetailGroup.visible = false;
    } else {
      buildingsGroup.visible = true;
      landmarksGroup.visible = true;
      treesGroup.visible = true;
      streetPropsGroup.visible = true;
      highDetailGroup.visible = true;
    }
  };

  return {
    root,
    setQuality,
    dispose: () => {
      // Tracked objects are disposed by buildCityScene.
    },
  };
}
