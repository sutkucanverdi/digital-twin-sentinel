import type { DeviceSpec, DeviceState, ZoneId } from "./types";

export const ICONS: Record<string, string> = {
  router: "📡", access_point: "📶", hub: "🧠", nas: "🗄️", ai_server: "🤖",
  ev_charger: "🔌", garage_door: "🚪", smoke: "🚨", camera: "📹", coffee_maker: "☕",
  fridge: "🧊", dishwasher: "🍽️", cooktop: "🍳", tv: "📺", vacuum: "🧹", lock: "🔒",
  pc: "🎮", laptop: "💻", treadmill: "🏃", washer: "🧺", leak: "💧", scale: "⚖️",
  irrigation: "🌱", phone: "📱", light: "💡",
};

export const KIND_LABEL: Record<string, string> = {
  router: "Router / firewall",
  access_point: "Wi-Fi access point",
  hub: "Smart home hub",
  nas: "NAS storage",
  ai_server: "Local AI server",
  ev_charger: "EV charger",
  garage_door: "Garage door",
  smoke: "Smoke & CO detector",
  camera: "Security camera",
  coffee_maker: "Coffee machine",
  fridge: "Fridge",
  dishwasher: "Dishwasher",
  cooktop: "Cooktop",
  tv: "Smart TV",
  vacuum: "Robot vacuum",
  lock: "Smart lock",
  pc: "Gaming PC",
  laptop: "Laptop",
  treadmill: "Treadmill",
  washer: "Washing machine",
  leak: "Water leak sensor",
  scale: "Smart scale",
  irrigation: "Garden irrigation",
  phone: "Smartphone",
  light: "Smart light",
};

/** Human-readable device type for headers, hover cards and lists. */
export function deviceKindLabel(kind: string): string {
  const label = KIND_LABEL[kind];
  if (label) return label;
  const spaced = kind.replace(/_/g, " ").trim();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : "Device";
}

export const ZONE_COLOR: Record<ZoneId, string> = {
  main: "#38bdf8",
  iot: "#a78bfa",
  cameras: "#fb923c",
  servers: "#34d399",
  infra: "#94a3b8",
  guest: "#fbbf24",
};

export type PinHealthState = "attack" | "alert" | "warning" | "active" | "ok" | "offline";

export const PIN_STATE_COLOR: Record<PinHealthState, string> = {
  attack: "#f43f5e",
  alert: "#ef4444",
  warning: "#f59e0b",
  active: "#38bdf8",
  ok: "#22c55e",
  offline: "#64748b",
};

export const PIN_STATE_LABEL: Record<PinHealthState, string> = {
  attack: "Under attack",
  alert: "Alert",
  warning: "Warning",
  active: "Active",
  ok: "Normal",
  offline: "Offline",
};

const pct = (v: unknown) => `${Math.round(Number(v))}%`;

function cap(v: unknown): string {
  const str = String(v ?? "").replace(/_/g, " ").trim();
  return str ? str[0].toUpperCase() + str.slice(1) : "Online";
}

/** One plain-language line describing what a device is doing right now. */
export function summary(spec: DeviceSpec, s: DeviceState | undefined): string {
  if (!s) return "Waiting for telemetry";
  if (s.online === false) return "Offline";
  switch (spec.kind) {
    case "coffee_maker": {
      const phase = { idle: "Idle", brewing: "Brewing", keep_warm: "Keeping warm" }[String(s.phase)] ?? cap(s.phase);
      return `${phase} · water ${pct(s.water_pct)} · beans ${pct(s.beans_pct)}`;
    }
    case "lock": return s.locked ? "Locked" : "Unlocked";
    case "garage_door": return s.open ? "Open" : "Closed";
    case "camera": return s.privacy ? "Privacy mode (lens off)" : s.recording ? "Recording motion" : "Watching";
    case "ev_charger":
      return !s.car_home ? "Car away" : s.charging ? `Charging · ${pct(s.soc_pct)}` : `Plugged in · ${pct(s.soc_pct)}${s.paused ? " · paused" : ""}`;
    case "nas": return `Encrypted · ${Math.round(Number(s.used_gb))} GB used`;
    case "ai_server": return cap(s.task);
    case "vacuum": return `${cap(s.phase)} · battery ${pct(s.battery_pct)}`;
    case "smoke": return s.alarm ? "Alarm triggered" : Number(s.co_ppm) > 0 ? `CO ${s.co_ppm} ppm · battery ${pct(s.battery_pct)}` : `All clear · battery ${pct(s.battery_pct)}`;
    case "leak": return s.wet ? "Water leak detected" : `Dry · battery ${pct(s.battery_pct)}`;
    case "irrigation": return cap(s.phase);
    case "phone": return s.home ? `At home · battery ${pct(s.battery_pct)}` : "Away";
    case "light": return s.on ? "On" : "Off";
    case "washer": case "dishwasher": return cap(s.phase);
    case "tv": case "cooktop": return s.on ? "On" : "Off";
    case "pc": return cap(s.mode);
    case "treadmill": return s.running ? "Running" : "Idle";
    case "router": return "Routing & firewall active";
    case "access_point": return "Wi-Fi active";
    case "hub": return "Automations running";
    case "fridge": return s.power_w > 40 ? "Compressor cooling" : "Holding temperature";
    default: return "Online";
  }
}

/** Short 1-2 word state label for metric tiles and badges. */
export function shortState(spec: DeviceSpec, s: DeviceState | undefined): string {
  if (!s) return "No data";
  if (s.online === false) return "Offline";
  switch (spec.kind) {
    case "coffee_maker": return { idle: "Idle", brewing: "Brewing", keep_warm: "Warm" }[String(s.phase)] ?? cap(s.phase);
    case "lock": return s.locked ? "Locked" : "Unlocked";
    case "garage_door": return s.open ? "Open" : "Closed";
    case "camera": return s.privacy ? "Privacy" : s.recording ? "Recording" : "Watching";
    case "ev_charger": return !s.car_home ? "Car away" : s.charging ? `Charging ${pct(s.soc_pct)}` : s.paused ? "Paused" : `Ready ${pct(s.soc_pct)}`;
    case "vacuum": return cap(s.phase);
    case "smoke": return s.alarm ? "Alarm" : "All clear";
    case "leak": return s.wet ? "Wet" : "Dry";
    case "phone": return s.home ? "At home" : "Away";
    case "light": case "tv": case "cooktop": return s.on ? "On" : "Off";
    case "washer": case "dishwasher": case "irrigation": return cap(s.phase);
    case "pc": return cap(s.mode);
    case "treadmill": return s.running ? "Running" : "Idle";
    default: return "Online";
  }
}

/** Compute the visual ring / status state for a device. */
export function devicePinState(
  spec: DeviceSpec,
  s: DeviceState | undefined,
  opts: { threat?: boolean; attack?: boolean; alertSeverity?: "warning" | "critical" | null; blockedHit?: boolean } = {},
): PinHealthState {
  if (opts.threat || opts.attack) return "attack";
  if (opts.alertSeverity === "critical" || opts.blockedHit) return "alert";
  if (spec.kind === "smoke" && s?.alarm) return "alert";
  if (spec.kind === "leak" && s?.wet) return "alert";
  if (s?.online === false) return "offline";
  if (opts.alertSeverity === "warning") return "warning";
  if (spec.kind === "coffee_maker" && s && Number(s.water_pct ?? 100) < 20) return "warning";
  if (isActive(spec, s)) return "active";
  return "ok";
}

/** Whether to draw the device as "doing something" on the plan. */
export function isActive(spec: DeviceSpec, s: DeviceState | undefined): boolean {
  if (!s) return false;
  switch (spec.kind) {
    case "coffee_maker": return s.phase !== "idle";
    case "camera": return Boolean(s.recording);
    case "lock": return !s.locked;
    case "garage_door": return Boolean(s.open);
    case "ev_charger": return Boolean(s.charging);
    case "smoke": return Boolean(s.alarm) || Number(s.co_ppm) > 0;
    case "leak": return Boolean(s.wet);
    case "vacuum": return s.phase === "cleaning";
    default: return s.power_w > 20;
  }
}

export const ACTION_LABEL: Record<string, string> = {
  brew: "Brew coffee", refill: "Refill water & beans", set_schedule: "Morning schedule",
  lock: "Lock door", unlock: "Unlock door", open: "Open door", close: "Close door", on: "Turn on", off: "Turn off",
  start: "Start charging", stop: "Pause charging", privacy_on: "Enable privacy", privacy_off: "Disable privacy",
};

/** Fields shown in the device panel (the rest are internal bookkeeping). */
export const HIDDEN_FIELDS = new Set(["ts", "power_w", "day", "phase_since", "changed_at", "override", "override_until", "brewed_today"]);
