import type { DeviceSpec, DeviceState, ZoneId } from "./types";

export const ICONS: Record<string, string> = {
  router: "🛜", access_point: "📶", hub: "🧠", nas: "🗄️", ai_server: "🤖",
  ev_charger: "🔌", garage_door: "🚪", smoke: "🚨", camera: "📹", coffee_maker: "☕",
  fridge: "🧊", dishwasher: "🍽️", cooktop: "🍳", tv: "📺", vacuum: "🧹", lock: "🔒",
  pc: "🎮", laptop: "💻", treadmill: "🏃", washer: "🫧", leak: "💧", scale: "⚖️",
  irrigation: "🌱", phone: "📱", light: "💡",
};

export const ZONE_COLOR: Record<ZoneId, string> = {
  main: "#38bdf8",
  iot: "#a78bfa",
  cameras: "#f87171",
  servers: "#34d399",
  infra: "#94a3b8",
  guest: "#fbbf24",
};

const pct = (v: unknown) => `${Math.round(Number(v))}%`;

/** One line describing what a device is doing. */
export function summary(spec: DeviceSpec, s: DeviceState | undefined): string {
  if (!s) return "no data yet";
  if (s.online === false) return "offline";
  switch (spec.kind) {
    case "coffee_maker": {
      const phase = { idle: "idle", brewing: "brewing…", keep_warm: "coffee ready, keeping warm" }[String(s.phase)] ?? String(s.phase);
      return `${phase} · water ${pct(s.water_pct)} · beans ${pct(s.beans_pct)}`;
    }
    case "lock": return s.locked ? "locked" : "UNLOCKED";
    case "garage_door": return s.open ? "open" : "closed";
    case "camera": return s.privacy ? "privacy mode (lens off)" : s.recording ? "● recording motion" : "watching";
    case "ev_charger":
      return !s.car_home ? "car away" : s.charging ? `charging · ${pct(s.soc_pct)}` : `plugged in · ${pct(s.soc_pct)}${s.paused ? " · paused" : ""}`;
    case "nas": return `${Math.round(Number(s.used_gb))} GB used · encrypted volume`;
    case "ai_server": return String(s.task);
    case "vacuum": return `${s.phase} · battery ${pct(s.battery_pct)}`;
    case "smoke": return s.alarm ? "ALARM" : Number(s.co_ppm) > 0 ? `ok · CO ${s.co_ppm} ppm` : `ok · battery ${pct(s.battery_pct)}`;
    case "leak": return s.wet ? "WET" : `dry · battery ${pct(s.battery_pct)}`;
    case "irrigation": return String(s.phase);
    case "phone": return s.home ? `home · ${pct(s.battery_pct)}` : "away";
    case "light": return s.on ? "on" : "off";
    case "washer": case "dishwasher": return String(s.phase);
    case "tv": case "cooktop": return s.on ? "on" : "off";
    case "pc": return String(s.mode);
    case "treadmill": return s.running ? "running" : "idle";
    default: return "online";
  }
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
  brew: "☕ Brew now", refill: "Refill water & beans", set_schedule: "Morning schedule",
  lock: "🔒 Lock", unlock: "🔓 Unlock", open: "Open", close: "Close", on: "On", off: "Off",
  start: "Start charging", stop: "Pause charging", privacy_on: "Privacy on", privacy_off: "Privacy off",
};

/** Fields shown in the device panel (the rest are internal bookkeeping). */
export const HIDDEN_FIELDS = new Set(["ts", "power_w", "day", "phase_since", "changed_at", "override", "override_until", "brewed_today"]);
