import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { SimWsClient, type ConnectionState } from "./net/wsClient";
import { buildCityScene, type CityBuildResult } from "./scene/city";
import { VehicleManager } from "./scene/vehicles";
import "./style.css";
import type {
  ControllerName,
  KpiState,
  NetworkPayload,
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

// Renderer (SRGBColorSpace + NeutralToneMapping, no bloom, balanced shadows)
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
});
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xb8cde0);
scene.fog = new THREE.Fog(0xb8cde0, 850, 2200);

const camera = new THREE.PerspectiveCamera(
  50,
  window.innerWidth / window.innerHeight,
  1.0,
  4000
);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 20;
controls.maxDistance = 1600;

const hemiLight = new THREE.HemisphereLight(0xeef6ff, 0x3b473d, 0.95);
scene.add(hemiLight);

const sunLight = new THREE.DirectionalLight(0xfff7e8, 1.45);
sunLight.position.set(820, 480, -180);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(1024, 1024);
sunLight.shadow.camera.left = -650;
sunLight.shadow.camera.right = 650;
sunLight.shadow.camera.top = 650;
sunLight.shadow.camera.bottom = -650;
sunLight.shadow.camera.near = 50;
sunLight.shadow.camera.far = 1800;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);
scene.add(sunLight.target);

const vehicleManager = new VehicleManager();
scene.add(vehicleManager.root);

let city: CityBuildResult | null = null;
let replayCtrl: JudgeReplayController | null = null;
let networkCenter = new THREE.Vector3(600, 0, -450);
let currentQuality: QualityPreset = "medium";
let currentSpeed = 1.0;
let currentController: string = "fixed";
let isPaused = false;
let followAmbulance = false;

// Active ambulance corridor timer tracking (sim seconds from first appearance)
const activeAmbFirstSeen = new Map<string, number>();

const junctionCards = new Map<
  string,
  { dot: HTMLSpanElement; phaseEl: HTMLSpanElement }
>();

function buildJunctionCards(junctions: string[]): void {
  signalsGrid.innerHTML = "";
  junctionCards.clear();
  for (const jid of junctions) {
    const card = document.createElement("div");
    card.className = "sig-card";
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
    signalsGrid.appendChild(card);
    junctionCards.set(jid, { dot, phaseEl });
  }
}

function setOverviewCamera(): void {
  followAmbulance = false;
  btnFollowAmb.classList.remove("active");
  controls.target.copy(networkCenter);
  camera.position.set(networkCenter.x, 420, networkCenter.z + 490);
  controls.update();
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

function updateControllerUi(activeCtrl: ControllerName | string): void {
  currentController = activeCtrl;
  document.querySelectorAll<HTMLButtonElement>(".c-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.ctrl === activeCtrl);
  });
}

function updatePreemptionBanner(preempted: string[] = []): void {
  if (currentController !== "mappo_preempt" && preempted.length === 0) {
    preemptBanner.classList.add("hidden");
    preemptBanner.classList.remove("active");
    return;
  }
  preemptBanner.classList.remove("hidden");
  if (preempted.length > 0) {
    preemptBanner.textContent = `Rule-based preemption ACTIVE: ${preempted.join(", ")}`;
    preemptBanner.classList.add("active");
  } else {
    preemptBanner.textContent = "Rule-based preemption STANDBY";
    preemptBanner.classList.remove("active");
  }
}

function updateCorridorTimer(
  simTime: number,
  vehicles: Array<{ id: string; type: string }>
): void {
  const activeIds = new Set<string>();
  for (const v of vehicles) {
    if (v.type === "ambulance") {
      activeIds.add(v.id);
      if (!activeAmbFirstSeen.has(v.id)) {
        activeAmbFirstSeen.set(v.id, simTime);
      }
    }
  }
  for (const vid of Array.from(activeAmbFirstSeen.keys())) {
    if (!activeIds.has(vid)) {
      activeAmbFirstSeen.delete(vid);
    }
  }
  if (activeAmbFirstSeen.size === 0) {
    corridorPill.classList.add("hidden");
    return;
  }
  let maxElapsed = 0.0;
  for (const startT of activeAmbFirstSeen.values()) {
    maxElapsed = Math.max(maxElapsed, Math.max(0.0, simTime - startT));
  }
  ambCorridorVal.textContent = maxElapsed.toFixed(1);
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

const wsClient = new SimWsClient({
  onConnectionChange: setConnectionUi,
  onMessage: (msg: ServerMessage) => {
    if (msg.type === "tick") {
      simTimeEl.textContent = msg.t.toFixed(1);
      updateControllerUi(msg.controller);
      updatePreemptionBanner(msg.preempted_junctions ?? []);
      updateCorridorTimer(msg.t, msg.vehicles);
      vehicleManager.pushTick(msg.t, msg.vehicles);
      city?.updateSignals(msg.signals);
      city?.updateAmbulanceRoutes(msg.ambulance_routes ?? {});
      updateSignalCards(msg.signals);
      updateKpis(msg.kpis);
      kpiChart.push(
        msg.t,
        String(msg.controller),
        Number(msg.kpis.avg_passenger_wait ?? 0),
        Number(msg.kpis.queue ?? 0)
      );
    } else if (msg.type === "status") {
      updateControllerUi(msg.controller);
      updatePreemptionBanner(msg.preempted_junctions ?? []);
      updatePauseUi(msg.paused);
      updateSpeedUi(msg.speed);
      scenarioSelect.value = msg.scenario;
      seedInput.value = String(msg.seed);
    } else if (msg.type === "reset_done") {
      vehicleManager.clear();
      activeAmbFirstSeen.clear();
      corridorPill.classList.add("hidden");
      updatePreemptionBanner([]);
      city?.updateAmbulanceRoutes({});
      kpiChart.clear();
      updatePauseUi(false);
      simTimeEl.textContent = "0.0";
      if (msg.scenario) scenarioSelect.value = msg.scenario;
      if (msg.seed !== undefined) seedInput.value = String(msg.seed);
    } else if (msg.type === "error") {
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
  sunLight.position.set(networkCenter.x + 260, 460, networkCenter.z + 240);

  city = buildCityScene(network);
  scene.add(city.root);
  replayCtrl = new JudgeReplayController(network);
  buildJunctionCards(network.junctions_order);
  applyQuality(currentQuality);
  setOverviewCamera();

  document.querySelectorAll<HTMLButtonElement>(".c-btn").forEach((btn) => {
    const c = btn.dataset.ctrl as ControllerName;
    btn.disabled = !status.available_controllers.includes(c);
  });
  updateControllerUi(status.controller);
  updatePreemptionBanner(status.preempted_junctions ?? []);
  updatePauseUi(status.paused);
  updateSpeedUi(status.speed);
  scenarioSelect.value = status.scenario;
  seedInput.value = String(status.seed);

  wsClient.connect();
}

// Wire HUD events
document.querySelectorAll<HTMLButtonElement>(".q-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const q = btn.dataset.quality as QualityPreset;
    if (q) applyQuality(q);
  });
});

document.querySelectorAll<HTMLButtonElement>(".c-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const ctrl = btn.dataset.ctrl;
    if (ctrl && !btn.disabled) {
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
  setOverviewCamera();
});

btnFollowAmb.addEventListener("click", () => {
  followAmbulance = !followAmbulance;
  btnFollowAmb.classList.toggle("active", followAmbulance);
  if (followAmbulance && !vehicleManager.getActiveAmbulancePosition()) {
    showToast("No active ambulance yet — click 'Spawn Ambulance' or wait for one.");
  }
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

  vehicleManager.update(currentSpeed, isPaused);
  city?.pulseEffects(performance.now());

  if (followAmbulance) {
    const ambPos = vehicleManager.getActiveAmbulancePosition();
    if (ambPos) {
      const delta = ambPos.clone().sub(controls.target);
      controls.target.lerp(ambPos, 0.12);
      camera.position.addScaledVector(delta, 0.12);
    }
  }

  controls.update();
  renderer.render(scene, camera);

  frameCount += 1;
  const now = performance.now();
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
