export type HvacMode = "off" | "heat";
export type FaultKind = "window_open" | "radiator_air";

export interface RoomSpec {
  id: string;
  name: string;
  floor: number;
  x: number;
  y: number;
  w: number;
  h: number;
  area_m2: number;
  window_m2: number;
  window_facing: "N" | "S" | "E" | "W" | "";
  radiator_w: number;
}

export interface Extra {
  kind: "garden" | "driveway" | "terrace" | "entrance" | "garage_door" | "stairs";
  floor: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface House {
  name: string;
  description: string;
  width_m: number;
  depth_m: number;
  floors: { level: number; name: string }[];
  rooms: RoomSpec[];
  extras: Extra[];
  devices: DeviceSpec[];
  device_actions: Record<string, string[]>;
  network: NetworkInfo;
  attacks: Record<string, AttackInfo>;
  security: SecurityInfo;
}

export interface AttackInfo {
  name: string;
  device: string;
  detail: string;
}

export interface SecurityInfo {
  accounts: number;
  acl: Record<string, { access: "read" | "write"; topic: string }[]>;
  signed_devices: string[];
}

export interface SecurityLive {
  active: Alert[];
  findings: number;
  rejected_commands: number;
  log: { ts: number; device: string; rule: string; text: string }[];
}

export type ZoneId = "main" | "iot" | "cameras" | "servers" | "infra" | "guest";

export interface DeviceSpec {
  id: string;
  name: string;
  kind: string;
  zone: ZoneId;
  room: string | null;
  floor: number;
  x: number;
  y: number;
  cloud: boolean;
}

/** Last reported state of a device: power plus kind-specific fields. */
export type DeviceState = { ts: number; power_w: number; online?: boolean } & Record<string, unknown>;

export interface DeviceEvent {
  device: string;
  name: string;
  ts: number;
  event: string;
  by?: string;
  reason?: string;
  cups?: number;
}

export interface Zone {
  id: ZoneId;
  name: string;
  ssid: string | null;
  vlan: number;
  security: string;
  purpose: string;
}

export interface MatrixCell {
  allow: boolean;
  services: string[];
  note: string;
}

export interface SecurityControl {
  id: string;
  name: string;
  status: "simulated" | "planned" | "implemented";
  detail: string;
}

export interface NetworkInfo {
  zones: Zone[];
  iot_isolation: { mode: "guest_ssid" | "second_router"; options: Record<string, string> };
  matrix: { rows: ZoneId[]; cols: string[]; cells: Record<string, Record<string, MatrixCell>> };
  controls: SecurityControl[];
  devices: Record<ZoneId, string[]>;
}

export interface NetworkLive {
  ts: number | null;
  pairs_kbps: Record<string, number>;
  pairs_total_mb: Record<string, number>;
  device_kbps: Record<string, number>;
  allowed: number;
  denied: number;
  policy_mismatch: number;
  blocked: { ts: number; src: string; dst: string; port: number; reason: string }[];
  flows: Flow[];
}

export interface Flow {
  src: string;
  dst: string;
  port: number;
  kbps: number;
  action: "allow" | "deny";
}

export interface RoomLive {
  temperature: number;
  twin_temperature: number;
  humidity: number;
  occupancy: boolean;
  people: number;
  hvac_mode: HvacMode;
  setpoint: number;
  valve: number; // % open
  heating: boolean;
  radiator_expected_w: number;
  heat_delivery_pct: number | null;
  power_w: number;
  q_dist_w: number;
  fidelity_rmse: number | null;
  status: "ok" | "warning" | "alert";
}

export interface Alert {
  id: number;
  room: string;
  kind: string; // heat_loss | heat_gain | humidity | device alerts (coffee_water, smoke, leak, offline, ...)
  severity: "warning" | "critical";
  title: string;
  detail: string;
  started_at: number;
  resolved_at: number | null;
  magnitude_w: number | null;
  diagnosis: "window" | "radiator" | "unknown" | null;
  device: string | null;
}

export interface Boiler {
  firing: boolean;
  flow_temp: number;
  gas_kw: number;
  gas_m3: number;
  expected_gas_kw: number;
}

export interface Link {
  transport: "memory" | "mqtt";
  broker_connected: boolean;
  secure?: boolean; // TLS + per-account login
  house_online: boolean;
  msg_rate: number;
}

export interface Snapshot {
  ts: number | null;
  speed: number;
  outdoor: { temperature?: number; humidity?: number; irradiance?: number };
  boiler: Boiler | null;
  rooms: Record<string, RoomLive>;
  totals: { power_w: number; electricity_kwh: number };
  alerts: Alert[];
  faults: Record<string, string[]>; // room -> faults; "network" -> active attacks
  link: Link;
  devices: Record<string, DeviceState>;
  device_events: DeviceEvent[];
  network: NetworkLive;
  security?: SecurityLive;
}

export interface HistoryPoint {
  seq: number;
  ts: number;
  room: string;
  temperature: number;
  twin_temperature: number;
  humidity: number;
  power_w: number;
  valve: number;
  setpoint: number;
  hvac_mode: HvacMode;
  q_dist_w: number;
}

export interface Forecast {
  t: number[];
  rooms: Record<string, number[]>;
  electricity_kwh: number;
  gas_m3: number;
  time_to_setpoint_min: Record<string, number | null>;
}

export interface ForecastResponse {
  baseline: Forecast;
  whatif: Forecast | null;
}

/** What is selected in the 3D house. */
export type Selection = { type: "room" | "device"; id: string };

export type WorkMode = "home" | "network" | "lab";
export type ZoneFilter = "all" | ZoneId | "blocked";
