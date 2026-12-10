export type HvacMode = "off" | "heat";
export type FaultKind = "window_open" | "radiator_air";

export interface RoomSpec {
  id: string;
  name: string;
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
  kind: "balcony" | "entrance";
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
  rooms: RoomSpec[];
  extras: Extra[];
}

export interface RoomLive {
  temperature: number;
  twin_temperature: number;
  humidity: number;
  occupancy: boolean;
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
  kind: "heat_loss" | "heat_gain" | "humidity";
  severity: "warning" | "critical";
  title: string;
  detail: string;
  started_at: number;
  resolved_at: number | null;
  magnitude_w: number | null;
  diagnosis: "window" | "radiator" | "unknown" | null;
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
  faults: Record<string, FaultKind[]>;
  link: Link;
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
