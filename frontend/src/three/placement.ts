import type { DeviceSpec, House } from "../types";

/** Where phones are drawn while their owner is at home. */
const PHONE_ROOM: Record<string, string> = { phone_p1: "living", phone_p2: "kitchen", phone_k1: "bedroom2", phone_k2: "bedroom3" };

const DEVICE_HEIGHT: Record<string, number> = {
  camera: 2.35, smoke: 2.5, access_point: 2.4, router: 1.75, hub: 1.45, nas: 1.1, ai_server: 0.75,
  garage_door: 2.5, ev_charger: 1.25, lock: 1.1, tv: 1.25, coffee_maker: 1.05, irrigation: 0.3, leak: 0.15,
  vacuum: 0.15, scale: 0.15,
};

/** Device position relative to its floor: [x, y, z] in metres. */
export function devicePosition(d: DeviceSpec, house: House): [number, number, number] {
  const room = PHONE_ROOM[d.id];
  if (room) {
    const r = house.rooms.find((x) => x.id === room)!;
    return [r.x + r.w * 0.35, 0.9, r.y + r.h * 0.6];
  }
  return [d.x, DEVICE_HEIGHT[d.kind] ?? 0.95, d.y];
}

export function deviceFloor(d: DeviceSpec, house: House): number {
  const room = PHONE_ROOM[d.id];
  return room ? house.rooms.find((x) => x.id === room)!.floor : d.floor;
}
