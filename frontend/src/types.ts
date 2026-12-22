export type QualityPreset = "low" | "medium" | "high";

export type ControllerName =
  | "fixed"
  | "actuated"
  | "maxpressure"
  | "mappo"
  | "mappo_preempt";

export type VehicleType =
  | "two_wheeler"
  | "auto_rickshaw"
  | "car"
  | "bus"
  | "ambulance";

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
  controller: ControllerName;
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
  t: number;
  controller: ControllerName | string;
  vehicles: VehicleState[];
  signals: Record<string, SignalState>;
  kpis: KpiState;
}

export interface StatusMessage {
  type: "status";
  controller: ControllerName | string;
  scenario: string;
  seed: number;
  speed: number;
  paused: boolean;
  sim_time: number;
}

export interface ResetDoneMessage {
  type: "reset_done";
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
  | ResetDoneMessage
  | ErrorMessage;
