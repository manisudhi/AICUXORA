import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { SimWsClient, type ConnectionState } from "./net/wsClient";
import { buildCityScene, type CityBuildResult } from "./scene/city";
import { VehicleManager } from "./scene/vehicles";
import "./style.css";
import type {
  AmbulanceTelemetry,
  ControllerName,
  KpiState,
  NetworkPayload,
  PreemptedJunctionInfo,
  QualityPreset,
  ServerMessage,
  SignalState,
  StatusPayload,
} from "./types";
import { KpiHistoryChart } from "./ui/kpiChart";
import { JudgeReplayController } from "./ui/replayView";

const PHASE_SHORT_NAMES: Record<number, string> = {
  0: "EW Thru+L",
  1: "NS Thru+L",
  2: "EW Right",
  3: "NS Right",
};

const ACTIVE_TO_UI_CONTROLLER: Record<string, ControllerName> = {
  fixed: "fixed",
  fixed_time: "fixed",
  actuated: "actuated",
  maxpressure: "maxpressure",
  max_pressure: "maxpressure",
  mappo: "mappo",
  mappo_preempt: "mappo_preempt",
};

interface CameraTransition {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  startTime: number;
  durationMs: number;
}

const isViteDev = Boolean(
  (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV
);
const apiBase =
  isViteDev || window.location.port === "5173" ? "" : "http://localhost:8000";

const canvas = document.getElementById("scene-canvas") as HTMLCanvasElement;
const connBadge = document.getElementById("conn-badge") as HTMLSpanElement;
const simTimeEl = document.getElementById("sim-time") as HTMLElement;
const fpsValEl = document.getElementById("fps-val") as HTMLElement;
const corridorPill = document.getElementById("corridor-timer-pill") as HTMLSpanElement;
const ambCorridorVal = document.getElementById("amb-corridor-val") as HTMLElement;
const preemptBanner = document.getElementById("preempt-banner") as HTMLSpanElement;

const btnPause = document.getElementById("btn-pause") as HTMLButtonElement;
const speedSlider = document.getElementById("speed-slider") as HTMLInputElement;
const speedValEl = document.getElementById("speed-val") as HTMLElement;
const btnOverview = document.getElementById("btn-overview") as HTMLButtonElement;
const btnFollowAmb = document.getElementById("btn-follow-amb") as HTMLButtonElement;
const btnReplayMode = document.getElementById("btn-replay-mode") as HTMLButtonElement;
const btnExitReplay = document.getElementById("btn-exit-replay") as HTMLButtonElement;
const btnToggleChart = document.getElementById("btn-toggle-chart") as HTMLButtonElement;
const chartBody = document.getElementById("chart-body") as HTMLDivElement;

const leftPanel = document.getElementById("left-panel") as HTMLElement;
const chartPanel = document.getElementById("chart-panel") as HTMLElement;
const kpiDock = document.getElementById("kpi-dock") as HTMLElement;

const scenarioSelect = document.getElementById("scenario-select") as HTMLSelectElement;
const seedInput = document.getElementById("seed-input") as HTMLInputElement;
const btnReset = document.getElementById("btn-reset") as HTMLButtonElement;
const btnSpawnAmb = document.getElementById("btn-spawn-amb") as HTMLButtonElement;
const signalsGrid = document.getElementById("signals-grid") as HTMLDivElement;
const toastEl = document.getElementById("toast") as HTMLDivElement;
const loadingOverlay = document.getElementById("loading-overlay") as HTMLDivElement;
const loadingFill = document.getElementById("loading-fill") as HTMLDivElement;
const loadingStatus = document.getElementById("loading-status") as HTMLElement;

THREE.DefaultLoadingManager.onProgress = (url, loaded, total) => {
  const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 50;
  loadingFill.style.width = `${Math.max(12, pct)}%`;
  const shortName = url.split("/").pop() || "asset";
  loadingStatus.textContent = `Loaded ${loaded}/${total}: ${shortName}`;
};
THREE.DefaultLoadingManager.onLoad = () => {
  loadingFill.style.width = "100%";
  loadingStatus.textContent = "Ready";
  window.setTimeout(() => loadingOverlay.classList.add("hidden"), 250);
};
THREE.DefaultLoadingManager.onError = (url) => {
  loadingStatus.textContent = `Asset fallback used for ${url.split("/").pop() || url}`;
};

const kpiChart = new KpiHistoryChart(
  document.getElementById("kpi-chart") as HTMLCanvasElement
);

const kpiEls = {
  paxWait: document.getElementById("kpi-pax-wait") as HTMLElement,
  ambDelay: document.getElementById("kpi-amb-delay") as HTMLElement,
  corridor: document.getElementById("kpi-corridor") as HTMLElement,
  queue: document.getElementById("kpi-queue") as HTMLElement,
  queueStats: document.getElementById("kpi-queue-stats") as HTMLElement,
  throughput: document.getElementById("kpi-throughput") as HTMLElement,
  backlog: document.getElementById("kpi-backlog") as HTMLElement,
  teleports: document.getElementById("kpi-teleports") as HTMLElement,
};

let toastTimer: number | null = null;
function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.add("hidden"), 4500);
}

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 0.96;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xd7c4ae);
scene.fog = new THREE.FogExp2(0xd8c6b2, 0.00048);

const camera = new THREE.PerspectiveCamera(
  50,
  window.innerWidth / window.innerHeight,
  0.5,
  4000
);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI / 2 - 0.06;
controls.minDistance = 10;
controls.maxDistance = 850;

const hemiLight = new THREE.HemisphereLight(0xffe9d4, 0x4b4238, 0.72);
scene.add(hemiLight);

const SUN_OFFSET = new THREE.Vector3(-230, 155, 185);
const sunLight = new THREE.DirectionalLight(0xffdfb4, 1.78);
sunLight.position.copy(SUN_OFFSET);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.left = -280;
sunLight.shadow.camera.right = 280;
sunLight.shadow.camera.top = 280;
sunLight.shadow.camera.bottom = -280;
sunLight.shadow.camera.near = 20;
sunLight.shadow.camera.far = 900;
sunLight.shadow.bias = -0.0006;
sunLight.shadow.normalBias = 0.04;
scene.add(sunLight);
scene.add(sunLight.target);

const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();
new RGBELoader().load(
  "/hdri/belfast_sunset_puresky_1k.hdr",
  (hdrTex) => {
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    const envRt = pmremGenerator.fromEquirectangular(hdrTex);
    scene.environment = envRt.texture;
    scene.environmentIntensity = 0.72;
    scene.background = hdrTex;
    scene.backgroundIntensity = 0.85;
    pmremGenerator.dispose();
  },
  undefined,
  () => {
    pmremGenerator.dispose();
  }
);

const vehicleManager = new VehicleManager();
scene.add(vehicleManager.root);

let city: CityBuildResult | null = null;
let replayCtrl: JudgeReplayController | null = null;
let networkCenter = new THREE.Vector3(600, 0, -450);
let currentQuality: QualityPreset = "medium";
let currentSpeed = 1.0;
let currentController: ControllerName = "fixed";
let activeControllerLabel: string = "fixed_time";
let lastControlEpoch = 0;
let pendingController: ControllerName | null = null;
let lastPreemptionEnabled = false;
let lastPreemptedCount = 0;
let isPaused = false;

let focusedJunctionId: string | null = null;
let trackedAmbulanceId: string | null = null;
let lastTrackedAmbPos: THREE.Vector3 | null = null;
let activeTransition: CameraTransition | null = null;

const raycaster = new THREE.Raycaster();
const pointerNdc = new THREE.Vector2();
let pointerDownX = 0;
let pointerDownY = 0;

window.setTimeout(() => loadingOverlay.classList.add("hidden"), 6000);

const junctionCards = new Map<
  string,
  { card: HTMLDivElement; dot: HTMLSpanElement; phaseEl: HTMLSpanElement }
>();

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function startFlyTo(
  targetPos: THREE.Vector3,
  targetLook: THREE.Vector3,
  durationMs = 700
): void {
  activeTransition = {
    startPos: camera.position.clone(),
    endPos: new THREE.Vector3(targetPos.x, Math.max(2.5, targetPos.y), targetPos.z),
    startTarget: controls.target.clone(),
    endTarget: new THREE.Vector3(targetLook.x, Math.max(0.0, targetLook.y), targetLook.z),
    startTime: performance.now(),
    durationMs,
  };
}

function updateFocusCardUi(): void {
  for (const [jid, entry] of junctionCards.entries()) {
    entry.card.classList.toggle("focused", jid === focusedJunctionId);
  }
}

function updateFollowBtnUi(): void {
  if (!trackedAmbulanceId) {
    btnFollowAmb.textContent = "Follow Amb";
    btnFollowAmb.classList.remove("active");
    return;
  }
  const ids = vehicleManager.getAmbulanceIds();
  const idx = ids.indexOf(trackedAmbulanceId);
  const label = idx >= 0 ? `Amb #${idx + 1}/${ids.length}` : trackedAmbulanceId;
  btnFollowAmb.textContent = label;
  btnFollowAmb.classList.add("active");
}

function releaseCameraLocks(): void {
  focusedJunctionId = null;
  trackedAmbulanceId = null;
  lastTrackedAmbPos = null;
  activeTransition = null;
  updateFocusCardUi();
  updateFollowBtnUi();
}

function focusJunction(jid: string): void {
  if (!city) return;
  const center = city.getJunctionCenters().get(jid);
  if (!center) return;
  trackedAmbulanceId = null;
  lastTrackedAmbPos = null;
  focusedJunctionId = jid;
  updateFollowBtnUi();
  updateFocusCardUi();
  const endLook = new THREE.Vector3(center.x, 0.5, center.z);
  const endPos = new THREE.Vector3(center.x + 42, 36, center.z + 46);
  startFlyTo(endPos, endLook, 700);
}

function selectAmbulance(vid: string): void {
  const pos = vehicleManager.getAmbulancePositionById(vid);
  if (!pos) return;
  focusedJunctionId = null;
  updateFocusCardUi();
  trackedAmbulanceId = vid;
  lastTrackedAmbPos = pos.clone();
  updateFollowBtnUi();
  const endLook = new THREE.Vector3(pos.x, 1.5, pos.z);
  const endPos = new THREE.Vector3(pos.x + 15, 11, pos.z + 18);
  startFlyTo(endPos, endLook, 650);
}

function setOverviewCamera(smooth = true): void {
  releaseCameraLocks();
  const endLook = networkCenter.clone();
  const endPos = new THREE.Vector3(networkCenter.x, 420, networkCenter.z + 490);
  if (smooth) {
    startFlyTo(endPos, endLook, 700);
  } else {
    controls.target.copy(endLook);
    camera.position.copy(endPos);
    controls.update();
  }
}

controls.addEventListener("start", () => {
  activeTransition = null;
});

canvas.addEventListener("wheel", () => {
  activeTransition = null;
}, { passive: true });

canvas.addEventListener("pointerdown", (ev: PointerEvent) => {
  pointerDownX = ev.clientX;
  pointerDownY = ev.clientY;
});

canvas.addEventListener("pointerup", (ev: PointerEvent) => {
  if (replayCtrl?.isActive()) return;
  const dist = Math.hypot(ev.clientX - pointerDownX, ev.clientY - pointerDownY);
  if (dist >= 5) return;

  const rect = canvas.getBoundingClientRect();
  pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNdc, camera);

  const ambTargets = vehicleManager.getAmbulanceRaycastTargets();
  if (ambTargets.length > 0) {
    const ambHits = raycaster.intersectObjects(ambTargets, false);
    if (ambHits.length > 0) {
      const ambId = String(ambHits[0].object.userData.ambulanceId ?? "");
      if (ambId) {
        selectAmbulance(ambId);
        return;
      }
    }
  }

  if (city) {
    const jTargets = city.getJunctionRaycastTargets();
    if (jTargets.length > 0) {
      const jHits = raycaster.intersectObjects(jTargets, false);
      if (jHits.length > 0) {
        const jid = String(jHits[0].object.userData.junctionId ?? "");
        if (jid) {
          focusJunction(jid);
        }
      }
    }
  }
});

window.addEventListener("keydown", (ev: KeyboardEvent) => {
  const tag = (ev.target as HTMLElement | null)?.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
  if (replayCtrl?.isActive()) return;

  if (ev.key >= "1" && ev.key <= "6") {
    focusJunction(`J${ev.key}`);
  } else if (ev.key === "0" || ev.key === "o" || ev.key === "O") {
    setOverviewCamera(true);
  } else if (ev.key === "Escape") {
    releaseCameraLocks();
  }
});

function buildJunctionCards(junctions: string[]): void {
  signalsGrid.innerHTML = "";
  junctionCards.clear();
  for (const jid of junctions) {
    const card = document.createElement("div");
    card.className = "sig-card";
    card.dataset.jid = jid;
    card.title = `Click to focus ${jid} (or press ${jid.replace("J", "")})`;
    const head = document.createElement("div");
    head.className = "sig-head";
    const title = document.createElement("span");
    title.textContent = jid;
    const dot = document.createElement("span");
    dot.className = "sig-dot";
    head.append(title, dot);

    const phaseEl = document.createElement("span");
    phaseEl.className = "sig-phase";
    phaseEl.textContent = "0: EW Thru+L";
    card.append(head, phaseEl);
    card.addEventListener("click", () => focusJunction(jid));
    signalsGrid.appendChild(card);
    junctionCards.set(jid, { card, dot, phaseEl });
  }
}

function applyQuality(preset: QualityPreset): void {
  currentQuality = preset;
  document.querySelectorAll<HTMLButtonElement>(".q-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.quality === preset);
  });

  if (preset === "low") {
    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = false;
    sunLight.castShadow = false;
  } else if (preset === "medium") {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.shadowMap.enabled = true;
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.map?.dispose();
    sunLight.shadow.map = null;
  } else {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.map?.dispose();
    sunLight.shadow.map = null;
  }
  city?.setQuality(preset);
}

function normalizeUiController(rawCtrl: string | undefined): ControllerName {
  if (!rawCtrl) return currentController;
  return ACTIVE_TO_UI_CONTROLLER[rawCtrl] ?? "fixed";
}

function updateControllerUi(rawCtrl: string): void {
  const mapped = normalizeUiController(rawCtrl);
  currentController = mapped;
  document.querySelectorAll<HTMLButtonElement>(".c-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.ctrl === mapped);
  });
}

function extractJunctionIds(
  preempted: Array<PreemptedJunctionInfo | string> = []
): string[] {
  return preempted.map((item) =>
    typeof item === "string" ? item : item.junction_id
  );
}

function updatePreemptionBanner(
  preemptionEnabled: boolean,
  preempted: Array<PreemptedJunctionInfo | string> = [],
  ambulances: AmbulanceTelemetry[] = []
): void {
  lastPreemptionEnabled = preemptionEnabled;
  const jids = extractJunctionIds(preempted);
  lastPreemptedCount = preemptionEnabled ? jids.length : 0;

  if (preemptionEnabled && jids.length > 0) {
    const labels = preempted.map((item) => {
      if (typeof item === "string") return item;
      const parts = [item.junction_id];
      if (item.fsm_state) parts.push(item.fsm_state);
      if ((item.compatible_amb_ids?.length ?? 0) >= 2) {
        parts.push(`×${item.compatible_amb_ids!.length}`);
      }
      return parts.join(":");
    });
    preemptBanner.textContent = `Preemption ACTIVE: ${labels.join(", ")}`;
    preemptBanner.classList.remove("hidden", "neutral");
    preemptBanner.classList.add("active");
    return;
  }
  if (preemptionEnabled) {
    preemptBanner.textContent = "Preemption STANDBY";
    preemptBanner.classList.remove("hidden", "active", "neutral");
    return;
  }
  if (ambulances.length > 0) {
    preemptBanner.textContent = "No Preemption";
    preemptBanner.classList.remove("hidden", "active");
    preemptBanner.classList.add("neutral");
    return;
  }
  preemptBanner.classList.add("hidden");
  preemptBanner.classList.remove("active", "neutral");
}

function updateAmbulanceTelemetryUi(ambulances: AmbulanceTelemetry[] = []): void {
  if (ambulances.length === 0) {
    corridorPill.classList.add("hidden");
    corridorPill.classList.remove("stalled");
    return;
  }
  let totalTravel = 0.0;
  let maxTravel = 0.0;
  const blockedReasons: string[] = [];
  let waitingCount = 0;
  for (const amb of ambulances) {
    const trv = Number(amb.travel_sec ?? 0.0);
    totalTravel += trv;
    if (trv > maxTravel) maxTravel = trv;
    if (amb.is_stalled || amb.blocked) {
      blockedReasons.push(amb.blockage_reason || "blocked");
    }
    if (amb.waiting_for_priority) waitingCount += 1;
  }
  const avgTravel = totalTravel / ambulances.length;
  const waitText = waitingCount > 0 ? ` · WAIT(${waitingCount})` : "";
  const stalledText =
    blockedReasons.length > 0
      ? ` · BLOCKED(${blockedReasons.length}: ${[...new Set(blockedReasons)].join("/")})`
      : "";
  ambCorridorVal.textContent = `${ambulances.length} · Avg ${avgTravel.toFixed(1)}s / Max ${maxTravel.toFixed(1)}s${waitText}${stalledText}`;
  corridorPill.classList.toggle("stalled", blockedReasons.length > 0);
  corridorPill.classList.remove("hidden");
}

function updatePauseUi(paused: boolean): void {
  isPaused = paused;
  btnPause.textContent = paused ? "Resume" : "Pause";
}

function updateSpeedUi(speed: number): void {
  currentSpeed = speed;
  speedSlider.value = String(speed);
  speedValEl.textContent = `${speed.toFixed(1)}x`;
}

function updateKpis(kpis: KpiState): void {
  kpiEls.paxWait.textContent = Number(kpis.avg_passenger_wait ?? 0).toFixed(1);
  kpiEls.ambDelay.textContent = Number(kpis.ambulance_delay ?? 0).toFixed(1);
  kpiEls.corridor.textContent = Number(kpis.corridor_time ?? 0).toFixed(1);
  kpiEls.queue.textContent = String(kpis.queue ?? 0);
  kpiEls.queueStats.textContent = `${Number(kpis.avg_queue ?? 0).toFixed(1)}/${kpis.max_queue ?? 0}`;
  kpiEls.throughput.textContent = String(kpis.throughput ?? 0);
  kpiEls.backlog.textContent = String(kpis.backlog ?? 0);
  kpiEls.teleports.textContent = String(kpis.teleports ?? 0);
}

function updateSignalCards(signals: Record<string, SignalState>): void {
  for (const [jid, sig] of Object.entries(signals)) {
    const card = junctionCards.get(jid);
    if (!card) continue;
    const phaseLabel = PHASE_SHORT_NAMES[sig.phase] ?? `Phase ${sig.phase}`;
    card.phaseEl.textContent = `${sig.phase}: ${phaseLabel}`;
    card.dot.classList.remove("yellow", "allred");
    if (sig.state.includes("y") || sig.state.includes("Y")) {
      card.dot.classList.add("yellow");
    } else if (!sig.state.includes("G") && !sig.state.includes("g")) {
      card.dot.classList.add("allred");
    }
  }
}

function setConnectionUi(state: ConnectionState): void {
  if (state === "connected") {
    connBadge.textContent = "Live";
    connBadge.className = "badge badge-ok";
  } else if (state === "reconnecting") {
    connBadge.textContent = "Reconnecting";
    connBadge.className = "badge badge-warn";
  } else {
    connBadge.textContent = "Connecting";
    connBadge.className = "badge badge-warn";
  }
}

function handleAuthoritativeController(
  msgEpoch: number | undefined,
  rawController: string | undefined,
  rawActiveController: string | undefined,
  preemptionEnabled: boolean,
  preempted: Array<PreemptedJunctionInfo | string>,
  ambulances: AmbulanceTelemetry[]
): boolean {
  const epoch = msgEpoch ?? lastControlEpoch;
  if (epoch < lastControlEpoch) {
    return false;
  }
  lastControlEpoch = epoch;

  const targetUi = normalizeUiController(rawActiveController ?? rawController);
  if (pendingController !== null) {
    if (targetUi === pendingController && epoch > 0) {
      pendingController = null;
    } else {
      return false;
    }
  }

  activeControllerLabel = String(rawActiveController ?? rawController ?? targetUi);
  updateControllerUi(targetUi);
  updatePreemptionBanner(preemptionEnabled, preempted, ambulances);
  return true;
}

const wsClient = new SimWsClient({
  onConnectionChange: setConnectionUi,
  onMessage: (msg: ServerMessage) => {
    if (msg.type === "controller_ack") {
      if (msg.control_epoch < lastControlEpoch) return;
      lastControlEpoch = msg.control_epoch;
      pendingController = null;
      activeControllerLabel = String(msg.active_controller ?? msg.controller);
      updateControllerUi(activeControllerLabel);
      updatePreemptionBanner(
        Boolean(msg.preemption_enabled),
        msg.preempted_junctions ?? [],
        []
      );
      city?.updateAmbulanceRoutes({}, false);
      return;
    }

    if (msg.type === "tick") {
      const ambulances = msg.ambulances ?? [];
      const preempted = msg.preempted_junctions ?? [];
      const preemptionEnabled = Boolean(msg.preemption_enabled);
      const accepted = handleAuthoritativeController(
        msg.control_epoch,
        String(msg.controller),
        msg.active_controller ? String(msg.active_controller) : undefined,
        preemptionEnabled,
        preempted,
        ambulances
      );
      if (!accepted) return;

      simTimeEl.textContent = msg.t.toFixed(1);
      updateAmbulanceTelemetryUi(ambulances);
      vehicleManager.pushTick(msg.t, msg.vehicles);
      city?.updateSignals(msg.signals);
      city?.updateAmbulanceRoutes(
        msg.ambulance_routes ?? {},
        preemptionEnabled && preempted.length > 0
      );
      updateSignalCards(msg.signals);
      updateKpis(msg.kpis);
      kpiChart.push(
        msg.t,
        String(msg.controller),
        Number(msg.kpis.avg_passenger_wait ?? 0),
        Number(msg.kpis.queue ?? 0)
      );
    } else if (msg.type === "status") {
      const ambulances = msg.ambulances ?? [];
      const preempted = msg.preempted_junctions ?? [];
      const preemptionEnabled = Boolean(msg.preemption_enabled);
      const accepted = handleAuthoritativeController(
        msg.control_epoch,
        String(msg.controller),
        msg.active_controller ? String(msg.active_controller) : undefined,
        preemptionEnabled,
        preempted,
        ambulances
      );
      if (!accepted) return;

      updateAmbulanceTelemetryUi(ambulances);
      updatePauseUi(msg.paused);
      updateSpeedUi(msg.speed);
      scenarioSelect.value = msg.scenario;
      seedInput.value = String(msg.seed);
    } else if (msg.type === "reset_done") {
      if (msg.control_epoch !== undefined && msg.control_epoch < lastControlEpoch) {
        return;
      }
      if (msg.control_epoch !== undefined) {
        lastControlEpoch = msg.control_epoch;
      }
      trackedAmbulanceId = null;
      lastTrackedAmbPos = null;
      updateFollowBtnUi();
      vehicleManager.clear();
      corridorPill.classList.add("hidden");
      corridorPill.classList.remove("stalled");
      updatePreemptionBanner(Boolean(msg.preemption_enabled), [], []);
      city?.updateAmbulanceRoutes({}, false);
      kpiChart.clear();
      updatePauseUi(false);
      simTimeEl.textContent = "0.0";
      if (msg.scenario) scenarioSelect.value = msg.scenario;
      if (msg.seed !== undefined) seedInput.value = String(msg.seed);
    } else if (msg.type === "error") {
      pendingController = null;
      showToast(msg.message);
    }
  },
});

async function bootstrap(): Promise<void> {
  const [netRes, statusRes] = await Promise.all([
    fetch(`${apiBase}/network`),
    fetch(`${apiBase}/status`),
  ]);
  if (!netRes.ok || !statusRes.ok) {
    throw new Error("Failed to load /network or /status from backend.");
  }
  const network = (await netRes.json()) as NetworkPayload;
  const status = (await statusRes.json()) as StatusPayload;

  networkCenter = new THREE.Vector3(
    network.bounds.center[0],
    0,
    -network.bounds.center[1]
  );
  sunLight.target.position.copy(networkCenter);
  sunLight.position.copy(networkCenter).add(SUN_OFFSET);

  city = buildCityScene(network, renderer.capabilities.getMaxAnisotropy());
  scene.add(city.root);
  replayCtrl = new JudgeReplayController(network);
  buildJunctionCards(network.junctions_order);
  applyQuality(currentQuality);
  setOverviewCamera(false);

  document.querySelectorAll<HTMLButtonElement>(".c-btn").forEach((btn) => {
    const c = btn.dataset.ctrl as ControllerName;
    btn.disabled = !status.available_controllers.includes(c);
  });

  if (status.control_epoch !== undefined) {
    lastControlEpoch = status.control_epoch;
  }
  activeControllerLabel = String(status.active_controller ?? status.controller);
  updateControllerUi(activeControllerLabel);
  updatePreemptionBanner(
    Boolean(status.preemption_enabled),
    status.preempted_junctions ?? [],
    status.ambulances ?? []
  );
  updateAmbulanceTelemetryUi(status.ambulances ?? []);
  updatePauseUi(status.paused);
  updateSpeedUi(status.speed);
  scenarioSelect.value = status.scenario;
  seedInput.value = String(status.seed);

  wsClient.connect();
}

document.querySelectorAll<HTMLButtonElement>(".q-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const q = btn.dataset.quality as QualityPreset;
    if (q) applyQuality(q);
  });
});

document.querySelectorAll<HTMLButtonElement>(".c-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const ctrl = btn.dataset.ctrl as ControllerName | undefined;
    if (ctrl && !btn.disabled) {
      pendingController = ctrl;
      updateControllerUi(ctrl);
      wsClient.send({ cmd: "set_controller", value: ctrl });
    }
  });
});

btnPause.addEventListener("click", () => {
  wsClient.send({ cmd: "pause", value: !isPaused });
});

speedSlider.addEventListener("input", () => {
  const val = Number(speedSlider.value);
  updateSpeedUi(val);
  wsClient.send({ cmd: "set_speed", value: val });
});

btnReset.addEventListener("click", () => {
  const scenario = scenarioSelect.value;
  const seed = Math.max(0, Number.parseInt(seedInput.value || "0", 10) || 0);
  wsClient.send({ cmd: "reset", scenario, seed });
});

btnSpawnAmb.addEventListener("click", () => {
  wsClient.send({ cmd: "spawn_ambulance" });
});

btnOverview.addEventListener("click", () => {
  setOverviewCamera(true);
});

btnFollowAmb.addEventListener("click", () => {
  const ids = vehicleManager.getAmbulanceIds();
  if (ids.length === 0) {
    releaseCameraLocks();
    showToast("No active ambulance yet — click 'Spawn Ambulance' or wait for one.");
    return;
  }
  const curIdx = trackedAmbulanceId ? ids.indexOf(trackedAmbulanceId) : -1;
  const nextId = ids[(curIdx + 1) % ids.length];
  selectAmbulance(nextId);
});

btnToggleChart.addEventListener("click", () => {
  const collapsed = chartBody.classList.toggle("hidden");
  btnToggleChart.textContent = collapsed ? "Show" : "Hide";
});

btnReplayMode.addEventListener("click", () => {
  if (!replayCtrl) return;
  leftPanel.classList.add("hidden");
  chartPanel.classList.add("hidden");
  kpiDock.classList.add("hidden");
  replayCtrl.open(apiBase).catch((err) => {
    leftPanel.classList.remove("hidden");
    chartPanel.classList.remove("hidden");
    kpiDock.classList.remove("hidden");
    showToast(err instanceof Error ? err.message : "Failed to open replay.");
  });
});

btnExitReplay.addEventListener("click", () => {
  replayCtrl?.close();
  leftPanel.classList.remove("hidden");
  chartPanel.classList.remove("hidden");
  kpiDock.classList.remove("hidden");
});

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  replayCtrl?.resize();
});

let frameCount = 0;
let lastFpsSample = performance.now();

function animate(): void {
  requestAnimationFrame(animate);

  if (replayCtrl?.isActive()) {
    replayCtrl.tickRender();
    return;
  }

  const now = performance.now();
  vehicleManager.update(currentSpeed, isPaused);
  city?.pulseEffects(now);

  if (activeTransition) {
    const rawT = (now - activeTransition.startTime) / activeTransition.durationMs;
    const t = Math.min(1, Math.max(0, rawT));
    const e = easeInOutCubic(t);
    camera.position.lerpVectors(activeTransition.startPos, activeTransition.endPos, e);
    controls.target.lerpVectors(activeTransition.startTarget, activeTransition.endTarget, e);
    if (t >= 1) {
      activeTransition = null;
    }
  } else if (trackedAmbulanceId) {
    const pos = vehicleManager.getAmbulancePositionById(trackedAmbulanceId);
    if (!pos) {
      const remaining = vehicleManager.getAmbulanceIds();
      if (remaining.length > 0) {
        selectAmbulance(remaining[0]);
      } else {
        trackedAmbulanceId = null;
        lastTrackedAmbPos = null;
        updateFollowBtnUi();
      }
    } else {
      if (lastTrackedAmbPos) {
        const dx = pos.x - lastTrackedAmbPos.x;
        const dz = pos.z - lastTrackedAmbPos.z;
        controls.target.x += dx;
        controls.target.z += dz;
        camera.position.x += dx;
        camera.position.z += dz;
      }
      lastTrackedAmbPos = pos.clone();
      updateFollowBtnUi();
    }
  }

  controls.update();
  controls.target.y = Math.max(0.0, controls.target.y);
  camera.position.y = Math.max(2.5, camera.position.y);

  sunLight.target.position.set(
    Math.round(controls.target.x / 4) * 4,
    0,
    Math.round(controls.target.z / 4) * 4
  );
  sunLight.position.copy(sunLight.target.position).add(SUN_OFFSET);
  sunLight.target.updateMatrixWorld();

  renderer.render(scene, camera);

  frameCount += 1;
  if (now - lastFpsSample >= 500) {
    const fps = Math.round((frameCount * 1000) / (now - lastFpsSample));
    fpsValEl.textContent = String(fps);
    frameCount = 0;
    lastFpsSample = now;
  }
}

bootstrap().catch((err) => {
  showToast(err instanceof Error ? err.message : "Failed to initialize 3D viewer.");
});
animate();

(window as unknown as Record<string, unknown>).__aicuxoraDebug = {
  setCamera: (
    px: number,
    py: number,
    pz: number,
    tx: number,
    ty: number,
    tz: number
  ) => {
    releaseCameraLocks();
    camera.position.set(px, Math.max(2.5, py), pz);
    controls.target.set(tx, Math.max(0.0, ty), tz);
    controls.update();
    renderer.render(scene, camera);
  },
  focusJunction: (jid: string) => focusJunction(jid),
  selectAmbulance: (vid: string) => selectAmbulance(vid),
  getCameraState: () => ({
    position: [camera.position.x, camera.position.y, camera.position.z],
    target: [controls.target.x, controls.target.y, controls.target.z],
    focusedJunctionId,
    trackedAmbulanceId,
    ambulanceIds: vehicleManager.getAmbulanceIds(),
  }),
  getStats: () => ({
    fps: Number(fpsValEl.textContent || "0"),
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    quality: currentQuality,
    simTime: simTimeEl.textContent,
    controlEpoch: lastControlEpoch,
    activeController: activeControllerLabel,
    preemptionEnabled: lastPreemptionEnabled,
    preemptedCount: lastPreemptedCount,
    vehicleGlbStatus: vehicleManager.getGlbLoadStatus(),
  }),
  setQuality: (q: QualityPreset) => applyQuality(q),
};
