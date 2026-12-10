export type HvacMode = "off" | "heat" | "cool" | "auto";
export type FaultKind = "window_open" | "hvac_degraded";

export interface RoomSpec {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  area_m2: number;
  window_m2: number;
  window_facing: "N" | "S" | "E" | "W";
  hvac_capacity_w: number;
}

export interface House {
  width_m: number;
  depth_m: number;
  rooms: RoomSpec[];
}

export interface RoomLive {
  temperature: number;
  twin_temperature: number;
  humidity: number;
  occupancy: boolean;
  hvac_mode: HvacMode;
  setpoint: number;
  hvac_state: "heating" | "cooling" | "idle";
  hvac_power_w: number;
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
}

export interface Snapshot {
  ts: number | null;
  speed: number;
  outdoor: { temperature?: number; humidity?: number; irradiance?: number };
  rooms: Record<string, RoomLive>;
  totals: { power_w: number; energy_kwh: number };
  alerts: Alert[];
  faults: Record<string, FaultKind[]>;
  link: Link;
}

export interface Link {
  transport: "memory" | "mqtt";
  broker_connected: boolean;
  house_online: boolean;
  msg_rate: number;
}

export interface HistoryPoint {
  seq: number;
  ts: number;
  room: string;
  temperature: number;
  twin_temperature: number;
  humidity: number;
  power_w: number;
  setpoint: number;
  hvac_mode: HvacMode;
  q_dist_w: number;
}

export interface Forecast {
  t: number[];
  rooms: Record<string, number[]>;
  energy_kwh: number;
  hvac_energy_kwh: number;
  time_to_setpoint_min: Record<string, number | null>;
}

export interface ForecastResponse {
  baseline: Forecast;
  whatif: Forecast | null;
}
