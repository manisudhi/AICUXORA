import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { VehicleState, VehicleType } from "../types";

const VEHICLE_TYPES: VehicleType[] = [
  "two_wheeler",
  "auto_rickshaw",
  "car",
  "bus",
  "ambulance",
];

const NOMINAL_LENGTH: Record<VehicleType, number> = {
  two_wheeler: 2.0,
  auto_rickshaw: 2.7,
  car: 4.2,
  bus: 10.5,
  ambulance: 5.0,
};

const MAX_INSTANCES = 512;
const MAX_AMBULANCE_FX = 16;

interface ParsedVehiclePose {
  id: string;
  type: VehicleType;
  x3: number;
  z3: number;
  rotY: number;
  scaleZ: number;
}

interface BufferedFrame {
  simTime: number;
  arrivedAt: number;
  vehicles: Map<string, ParsedVehiclePose>;
}

function addColoredBox(
  parts: THREE.BufferGeometry[],
  sx: number,
  sy: number,
  sz: number,
  px: number,
  py: number,
  pz: number,
  hexColor: number,
  rx = 0
): void {
  const box = new THREE.BoxGeometry(sx, sy, sz);
  if (rx !== 0) box.rotateX(rx);
  box.translate(px, py, pz);
  const nonIdx = box.toNonIndexed();
  if (nonIdx.getAttribute("uv")) nonIdx.deleteAttribute("uv");
  const count = nonIdx.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  const col = new THREE.Color(hexColor);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  nonIdx.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  parts.push(nonIdx);
  box.dispose();
}

function buildProceduralVehicleGeometry(vtype: VehicleType): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // All geometries face +Z with bottom at y=0 and nominal SUMO length along Z

  if (vtype === "two_wheeler") {
    // Tires (front +Z, rear -Z), frame, rider, helmet
    addColoredBox(parts, 0.16, 0.44, 0.44, 0, 0.22, 0.65, 0x111827);
    addColoredBox(parts, 0.16, 0.44, 0.44, 0, 0.22, -0.65, 0x111827);
    addColoredBox(parts, 0.42, 0.45, 1.45, 0, 0.56, 0.0, 0x06b6d4);
    addColoredBox(parts, 0.65, 0.12, 0.16, 0, 0.96, 0.48, 0x94a3b8); // handlebars
    addColoredBox(parts, 0.26, 0.14, 0.08, 0, 0.78, 0.78, 0xfef08a); // headlight
    addColoredBox(parts, 0.44, 0.52, 0.45, 0, 1.04, -0.1, 0x1e293b); // rider jacket
    addColoredBox(parts, 0.30, 0.30, 0.32, 0, 1.44, -0.04, 0xf8fafc); // helmet
  } else if (vtype === "auto_rickshaw") {
    // Iconic green + yellow Indian auto-rickshaw
    addColoredBox(parts, 0.20, 0.42, 0.42, 0, 0.21, 0.98, 0x111827); // front wheel
    addColoredBox(parts, 0.20, 0.42, 0.42, -0.52, 0.21, -0.82, 0x111827);
    addColoredBox(parts, 0.20, 0.42, 0.42, 0.52, 0.21, -0.82, 0x111827);
    addColoredBox(parts, 1.28, 0.65, 2.35, 0, 0.62, -0.05, 0x15803d); // green lower body
    addColoredBox(parts, 1.24, 0.68, 1.75, 0, 1.28, -0.22, 0xfacc15); // yellow canopy
    addColoredBox(parts, 0.96, 0.48, 0.12, 0, 1.18, 0.72, 0x1e293b, -0.18); // windshield
    addColoredBox(parts, 0.36, 0.16, 0.08, 0, 0.56, 1.15, 0xfef08a); // headlight
  } else if (vtype === "car") {
    // 4 wheels, sedan body, tinted cabin, headlights & taillights
    addColoredBox(parts, 0.22, 0.54, 0.54, -0.78, 0.27, 1.25, 0x111827);
    addColoredBox(parts, 0.22, 0.54, 0.54, 0.78, 0.27, 1.25, 0x111827);
    addColoredBox(parts, 0.22, 0.54, 0.54, -0.78, 0.27, -1.25, 0x111827);
    addColoredBox(parts, 0.22, 0.54, 0.54, 0.78, 0.27, -1.25, 0x111827);
    addColoredBox(parts, 1.72, 0.58, 4.10, 0, 0.54, 0.0, 0x3b82f6); // lower chassis
    addColoredBox(parts, 1.48, 0.52, 2.15, 0, 1.06, -0.18, 0x1e293b); // glass cabin
    addColoredBox(parts, 1.38, 0.10, 1.70, 0, 1.32, -0.20, 0x60a5fa); // roof cap
    addColoredBox(parts, 1.44, 0.14, 0.08, 0, 0.58, 2.06, 0xfef9c3); // headlights
    addColoredBox(parts, 1.44, 0.14, 0.08, 0, 0.58, -2.06, 0xef4444); // taillights
  } else if (vtype === "bus") {
    // City transit bus (orange/cream)
    addColoredBox(parts, 0.28, 0.85, 0.85, -1.12, 0.425, 3.2, 0x111827);
    addColoredBox(parts, 0.28, 0.85, 0.85, 1.12, 0.425, 3.2, 0x111827);
    addColoredBox(parts, 0.28, 0.85, 0.85, -1.12, 0.425, -3.2, 0x111827);
    addColoredBox(parts, 0.28, 0.85, 0.85, 1.12, 0.425, -3.2, 0x111827);
    addColoredBox(parts, 2.42, 1.25, 10.3, 0, 1.05, 0.0, 0xea580c); // lower body
    addColoredBox(parts, 2.38, 1.15, 10.1, 0, 2.25, 0.0, 0x1e293b); // window band
    addColoredBox(parts, 2.36, 0.24, 10.1, 0, 2.94, 0.0, 0xf8fafc); // roof
    addColoredBox(parts, 1.60, 0.22, 3.2, 0, 3.16, 0.0, 0xcbd5e1); // AC pod
    addColoredBox(parts, 2.0, 0.22, 0.08, 0, 0.78, 5.16, 0xfef9c3); // headlights
    addColoredBox(parts, 2.0, 0.22, 0.08, 0, 0.78, -5.16, 0xef4444); // taillights
  } else {
    // Ambulance: white box van + red stripe + roof lightbar
    addColoredBox(parts, 0.26, 0.68, 0.68, -0.90, 0.34, 1.55, 0x111827);
    addColoredBox(parts, 0.26, 0.68, 0.68, 0.90, 0.34, 1.55, 0x111827);
    addColoredBox(parts, 0.26, 0.68, 0.68, -0.90, 0.34, -1.55, 0x111827);
    addColoredBox(parts, 0.26, 0.68, 0.68, 0.90, 0.34, -1.55, 0x111827);
    addColoredBox(parts, 1.92, 1.50, 3.45, 0, 1.12, -0.68, 0xf8fafc); // rear cabin
    addColoredBox(parts, 1.88, 0.95, 1.45, 0, 0.85, 1.72, 0xf1f5f9); // front cab/hood
    addColoredBox(parts, 1.70, 0.55, 0.85, 0, 1.38, 1.38, 0x1e293b, -0.22); // windshield
    addColoredBox(parts, 1.96, 0.22, 3.50, 0, 1.05, -0.68, 0xdc2626); // red stripe
    addColoredBox(parts, 0.55, 0.08, 1.10, 0, 1.91, -0.70, 0xdc2626); // roof cross bar 1
    addColoredBox(parts, 1.10, 0.08, 0.55, 0, 1.91, -0.70, 0xdc2626); // roof cross bar 2
    addColoredBox(parts, 0.55, 0.20, 0.28, -0.32, 1.96, 1.15, 0xef4444); // lightbar red
    addColoredBox(parts, 0.55, 0.20, 0.28, 0.32, 1.96, 1.15, 0x38bdf8); // lightbar blue
    addColoredBox(parts, 1.55, 0.18, 0.08, 0, 0.65, 2.45, 0xfef9c3); // headlights
  }

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

function shortestAngleDiff(fromRad: number, toRad: number): number {
  return Math.atan2(Math.sin(toRad - fromRad), Math.cos(toRad - fromRad));
}

function parseVehicle(v: VehicleState): ParsedVehiclePose {
  const vtype: VehicleType = VEHICLE_TYPES.includes(v.type as VehicleType)
    ? (v.type as VehicleType)
    : "car";
  const angleRad = (v.angle * Math.PI) / 180.0;
  const len = v.length > 0.1 ? v.length : NOMINAL_LENGTH[vtype];
  // SUMO reports front bumper (x, y); transform to vehicle center in Three.js
  const x3 = v.x - Math.sin(angleRad) * (len * 0.5);
  const z3 = -v.y + Math.cos(angleRad) * (len * 0.5);
  const rotY = Math.PI - angleRad;
  return {
    id: v.id,
    type: vtype,
    x3,
    z3,
    rotY,
    scaleZ: len / NOMINAL_LENGTH[vtype],
  };
}

export class VehicleManager {
  public readonly root = new THREE.Group();
  private readonly meshes: Record<VehicleType, THREE.InstancedMesh>;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly material: THREE.MeshStandardMaterial;
  private readonly dummy = new THREE.Object3D();

  private readonly ambFxGroup = new THREE.Group();
  private readonly ambRings: THREE.Mesh[] = [];
  private readonly ambBeacons: THREE.Mesh[] = [];
  private readonly ambRingGeom: THREE.RingGeometry;
  private readonly ambBeaconGeom: THREE.SphereGeometry;
  private readonly ambRingMat: THREE.MeshBasicMaterial;
  private readonly ambBeaconMat: THREE.MeshBasicMaterial;

  private prevFrame: BufferedFrame | null = null;
  private currFrame: BufferedFrame | null = null;
  private activeAmbulancePos: THREE.Vector3 | null = null;

  constructor() {
    this.material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.48,
      metalness: 0.12,
    });

    const meshesPartial = {} as Record<VehicleType, THREE.InstancedMesh>;
    for (const vtype of VEHICLE_TYPES) {
      const geom = buildProceduralVehicleGeometry(vtype);
      this.geometries.push(geom);
      const im = new THREE.InstancedMesh(geom, this.material, MAX_INSTANCES);
      im.count = 0;
      im.castShadow = true;
      im.receiveShadow = true;
      im.frustumCulled = false;
      this.root.add(im);
      meshesPartial[vtype] = im;
    }
    this.meshes = meshesPartial;

    // Ambulance highlight pool: glowing ground ring + roof beacon
    this.ambRingGeom = new THREE.RingGeometry(2.8, 3.9, 32);
    this.ambRingGeom.rotateX(-Math.PI / 2);
    this.ambBeaconGeom = new THREE.SphereGeometry(0.55, 12, 10);
    this.ambRingMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ambBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.92,
    });
    for (let i = 0; i < MAX_AMBULANCE_FX; i++) {
      const ring = new THREE.Mesh(this.ambRingGeom, this.ambRingMat);
      ring.visible = false;
      ring.position.y = 0.06;
      this.ambFxGroup.add(ring);
      this.ambRings.push(ring);

      const beacon = new THREE.Mesh(this.ambBeaconGeom, this.ambBeaconMat);
      beacon.visible = false;
      beacon.position.y = 3.1;
      this.ambFxGroup.add(beacon);
      this.ambBeacons.push(beacon);
    }
    this.root.add(this.ambFxGroup);
  }

  pushTick(simTime: number, vehicles: VehicleState[]): void {
    const map = new Map<string, ParsedVehiclePose>();
    for (const v of vehicles) {
      map.set(v.id, parseVehicle(v));
    }
    const nextFrame: BufferedFrame = {
      simTime,
      arrivedAt: performance.now(),
      vehicles: map,
    };

    if (this.currFrame && simTime <= this.currFrame.simTime) {
      // Simulation time wrapped or reset: drop stale interpolation buffer
      this.prevFrame = null;
    } else {
      this.prevFrame = this.currFrame;
    }
    this.currFrame = nextFrame;
  }

  clear(): void {
    this.prevFrame = null;
    this.currFrame = null;
    this.activeAmbulancePos = null;
    for (const vtype of VEHICLE_TYPES) {
      this.meshes[vtype].count = 0;
      this.meshes[vtype].instanceMatrix.needsUpdate = true;
    }
    for (let i = 0; i < MAX_AMBULANCE_FX; i++) {
      this.ambRings[i].visible = false;
      this.ambBeacons[i].visible = false;
    }
  }

  update(speed: number, paused: boolean): void {
    if (!this.currFrame) {
      for (const vtype of VEHICLE_TYPES) {
        this.meshes[vtype].count = 0;
      }
      for (let i = 0; i < MAX_AMBULANCE_FX; i++) {
        this.ambRings[i].visible = false;
        this.ambBeacons[i].visible = false;
      }
      return;
    }

    let alpha = 1.0;
    const now = performance.now();
    if (this.prevFrame && !paused) {
      const simDt = Math.max(0.1, this.currFrame.simTime - this.prevFrame.simTime);
      const expectedWallMs = (simDt * 1000.0) / Math.max(0.5, speed);
      const elapsedMs = now - this.currFrame.arrivedAt;
      // Interpolate between prevFrame and currFrame; never extrapolate (> 1.0)
      alpha = Math.min(1.0, Math.max(0.0, elapsedMs / Math.max(40.0, expectedWallMs)));
    }

    const counts: Record<VehicleType, number> = {
      two_wheeler: 0,
      auto_rickshaw: 0,
      car: 0,
      bus: 0,
      ambulance: 0,
    };

    let firstAmbPos: THREE.Vector3 | null = null;
    let ambFxCount = 0;
    const pulse = 1.0 + 0.18 * Math.sin(now * 0.009);
    this.ambBeaconMat.color.setHex(Math.sin(now * 0.012) >= 0 ? 0xef4444 : 0x38bdf8);

    for (const [vid, curr] of this.currFrame.vehicles.entries()) {
      const idx = counts[curr.type];
      if (idx >= MAX_INSTANCES) continue;

      const prev = this.prevFrame?.vehicles.get(vid);
      let x3 = curr.x3;
      let z3 = curr.z3;
      let rotY = curr.rotY;

      if (prev && alpha < 1.0) {
        x3 = prev.x3 + (curr.x3 - prev.x3) * alpha;
        z3 = prev.z3 + (curr.z3 - prev.z3) * alpha;
        rotY = prev.rotY + shortestAngleDiff(prev.rotY, curr.rotY) * alpha;
      }

      this.dummy.position.set(x3, 0.0, z3);
      this.dummy.rotation.set(0.0, rotY, 0.0);
      this.dummy.scale.set(1.0, 1.0, curr.scaleZ);
      this.dummy.updateMatrix();

      this.meshes[curr.type].setMatrixAt(idx, this.dummy.matrix);
      counts[curr.type] = idx + 1;

      if (curr.type === "ambulance") {
        if (firstAmbPos === null) {
          firstAmbPos = new THREE.Vector3(x3, 0.0, z3);
        }
        if (ambFxCount < MAX_AMBULANCE_FX) {
          const ring = this.ambRings[ambFxCount];
          ring.visible = true;
          ring.position.set(x3, 0.06, z3);
          ring.scale.set(pulse, pulse, 1.0);

          const beacon = this.ambBeacons[ambFxCount];
          beacon.visible = true;
          beacon.position.set(x3, 3.15 + 0.2 * Math.sin(now * 0.008), z3);
          ambFxCount += 1;
        }
      }
    }

    for (let i = ambFxCount; i < MAX_AMBULANCE_FX; i++) {
      this.ambRings[i].visible = false;
      this.ambBeacons[i].visible = false;
    }

    this.activeAmbulancePos = firstAmbPos;

    for (const vtype of VEHICLE_TYPES) {
      this.meshes[vtype].count = counts[vtype];
      this.meshes[vtype].instanceMatrix.needsUpdate = true;
    }
  }

  getActiveAmbulancePosition(): THREE.Vector3 | null {
    return this.activeAmbulancePos ? this.activeAmbulancePos.clone() : null;
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
    this.ambRingGeom.dispose();
    this.ambBeaconGeom.dispose();
    this.ambRingMat.dispose();
    this.ambBeaconMat.dispose();
  }
}
