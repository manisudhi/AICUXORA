export type QualityPreset = "low" | "medium" | "high";

export type ControllerName =
  | "fixed"
  | "actuated"
  | "maxpressure"
  | "mappo"
  | "mappo_preempt";

export type ActiveControllerName =
  | "fixed_time"
  | "actuated"
  | "max_pressure"
  | "mappo"
  | "mappo_preempt";

export type VehicleType =
  | "two_wheeler"
  | "auto_rickshaw"
  | "car"
  | "bus"
  | "ambulance";

export interface PreemptedJunctionInfo {
  junction_id: string;
  phase_id: number;
  target_amb_id: string;
  compatible_amb_ids?: string[];
  waiting_amb_ids?: string[];
  fsm_state?: string;
  hold_elapsed_sec: number;
  reason: string;
}

export interface AmbulanceTelemetry {
  id: string;
  edge_id: string;
  lane_id: string;
  next_junction?: string;
  approach?: string;
  movement?: string;
  required_phase?: number | null;
  eta?: number;
  dist_to_stop?: number;
  speed: number;
  wait_sec: number;
  travel_sec: number;
  is_preempted: boolean;
  waiting_for_priority?: boolean;
  is_stalled: boolean;
  blocked?: boolean;
  blockage_reason?: string;
  blocking_vehicle_id?: string;
  blocking_vehicle_type?: string;
  crossed_junction?: boolean;
  emergency_status?: string;
  status: string;
}

export interface NetworkBounds {
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
  center: [number, number];
}

export interface NetworkLane {
  id: string;
  edge_id: string;
  index: number;
  width: number;
  length: number;
  shape: [number, number][];
  from_node: string;
  to_node: string;
  is_pocket: boolean;
  is_incoming_to_tls: boolean;
  dirs: string[];
}

export interface NetworkJunction {
  id: string;
  type: string;
  is_tls: boolean;
  coord: [number, number];
  shape: [number, number][];
}

export interface TlsLinkInfo {
  index: number;
  from_lane: string;
  to_lane: string;
  direction: "l" | "s" | "r" | string;
  axis: "EW" | "NS" | string;
  stop_pos: [number, number];
  dir_vec: [number, number];
  lane_width: number;
}

export interface NetworkPayload {
  bounds: NetworkBounds;
  junctions_order: string[];
  lanes: NetworkLane[];
  junctions: NetworkJunction[];
  tls_links: Record<string, TlsLinkInfo[]>;
  phase_names: Record<string, string>;
}

export interface StatusPayload {
  controllers: ControllerName[];
  available_controllers: ControllerName[];
  scenarios: string[];
  checkpoint_exists: boolean;
  control_epoch?: number;
  controller: ControllerName;
  active_controller?: ActiveControllerName | string;
  preemption_enabled?: boolean;
  preempted_junctions?: PreemptedJunctionInfo[] | string[];
  ambulances?: AmbulanceTelemetry[];
  scenario: string;
  seed: number;
  speed: number;
  paused: boolean;
  sim_time: number;
}

export interface VehicleState {
  id: string;
  type: VehicleType | string;
  x: number;
  y: number;
  angle: number;
  length: number;
}

export interface SignalState {
  phase: number;
  state: string;
}

export interface KpiState {
  avg_passenger_wait: number;
  ambulance_delay: number;
  corridor_time?: number;
  avg_queue?: number;
  max_queue?: number;
  queue: number;
  throughput: number;
  backlog: number;
  teleports: number;
}

export interface TickMessage {
  type: "tick";
  control_epoch?: number;
  t: number;
  controller: ControllerName | string;
  active_controller?: ActiveControllerName | string;
  preemption_enabled?: boolean;
  preempted_junctions?: PreemptedJunctionInfo[] | string[];
  ambulances?: AmbulanceTelemetry[];
  vehicles: VehicleState[];
  signals: Record<string, SignalState>;
  kpis: KpiState;
  ambulance_routes?: Record<string, string[]>;
}

export interface StatusMessage {
  type: "status";
  control_epoch?: number;
  controller: ControllerName | string;
  active_controller?: ActiveControllerName | string;
  preemption_enabled?: boolean;
  preempted_junctions?: PreemptedJunctionInfo[] | string[];
  ambulances?: AmbulanceTelemetry[];
  scenario: string;
  seed: number;
  speed: number;
  paused: boolean;
  sim_time: number;
}

export interface ControllerAckMessage {
  type: "controller_ack";
  control_epoch: number;
  controller: ControllerName | string;
  active_controller: ActiveControllerName | string;
  preemption_enabled: boolean;
  preempted_junctions: PreemptedJunctionInfo[];
}

export interface ResetDoneMessage {
  type: "reset_done";
  control_epoch?: number;
  controller?: ControllerName | string;
  active_controller?: ActiveControllerName | string;
  preemption_enabled?: boolean;
  preempted_junctions?: PreemptedJunctionInfo[];
  scenario?: string;
  seed?: number;
}

export interface ErrorMessage {
  type: "error";
  message: string;
}

export type ServerMessage =
  | TickMessage
  | StatusMessage
  | ControllerAckMessage
  | ResetDoneMessage
  | ErrorMessage;

export interface CompactReplayFrame {
  t: number;
  v: [string, number, number, number, number, number][];
  s: Record<string, [number, string]>;
  k: KpiState;
}

export interface ReplaySideData {
  summary: KpiState;
  frames: CompactReplayFrame[];
}

export interface ReplayPayload {
  scenario: string;
  seed: number;
  split: string;
  horizon: number;
  vehicle_types: VehicleType[];
  junctions: string[];
  route_file: string;
  route_sha256: string;
  fixed: ReplaySideData;
  mappo: ReplaySideData;
}
