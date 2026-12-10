import type { FaultKind, ForecastResponse, HvacMode } from "./types";

async function post(path: string, body: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

export const setHvac = (room: string, hvac_mode: HvacMode, setpoint: number) =>
  post(`/api/rooms/${room}/hvac`, { hvac_mode, setpoint });

export const setSpeed = (speed: number) => post("/api/sim/speed", { speed });

export const injectFault = (room: string, kind: FaultKind) => post("/api/scenario", { action: "inject", room, kind });

export const setAttack = (kind: string, on: boolean) =>
  post("/api/scenario", { action: on ? "inject" : "stop", kind });

export const clearFaults = (room?: string) => post("/api/scenario", { action: "clear", room: room ?? null });

export async function getForecast(room: string, whatIf?: { hvac_mode: HvacMode; setpoint: number }): Promise<ForecastResponse> {
  const q = new URLSearchParams({ room, hours: "3" });
  if (whatIf) {
    q.set("hvac_mode", whatIf.hvac_mode);
    q.set("setpoint", String(whatIf.setpoint));
  }
  const res = await fetch(`/api/forecast?${q}`);
  if (!res.ok) throw new Error(`forecast: ${res.status}`);
  return res.json();
}

export const commandDevice = (id: string, action: string, extra: Record<string, unknown> = {}) =>
  post(`/api/devices/${id}`, { action, ...extra });
