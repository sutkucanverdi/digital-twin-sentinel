/**
 * Turns the plan (rooms as rectangles, x east / y south, metres) into wall
 * segments for the 3D model. Three.js: x = plan x, z = plan y, y = up.
 */
import type { Extra, RoomSpec } from "../types";

export const FLOOR_HEIGHT = 3.0; // level to level
export const WALL_HEIGHT = 2.6;
export const WALL_T = 0.12;
const EPS = 1e-6;

export interface WallSeg {
  x1: number; z1: number; x2: number; z2: number;
  kind: "exterior" | "interior" | "window";
  rooms: string[];
}

type Edge = { o: "h" | "v"; c: number; a: number; b: number; side: -1 | 1; room: RoomSpec };

function edgesOf(r: RoomSpec): Edge[] {
  return [
    { o: "h", c: r.y, a: r.x, b: r.x + r.w, side: -1, room: r }, // north
    { o: "h", c: r.y + r.h, a: r.x, b: r.x + r.w, side: 1, room: r }, // south
    { o: "v", c: r.x, a: r.y, b: r.y + r.h, side: -1, room: r }, // west
    { o: "v", c: r.x + r.w, a: r.y, b: r.y + r.h, side: 1, room: r }, // east
  ];
}

const FACING_SIDE: Record<string, { o: "h" | "v"; side: -1 | 1 }> = {
  N: { o: "h", side: -1 }, S: { o: "h", side: 1 }, W: { o: "v", side: -1 }, E: { o: "v", side: 1 },
};

function subtract(a: number, b: number, cuts: [number, number][]): [number, number][] {
  let parts: [number, number][] = [[a, b]];
  for (const [ca, cb] of cuts) {
    const next: [number, number][] = [];
    for (const [pa, pb] of parts) {
      if (cb <= pa + EPS || ca >= pb - EPS) { next.push([pa, pb]); continue; }
      if (ca > pa + EPS) next.push([pa, ca]);
      if (cb < pb - EPS) next.push([cb, pb]);
    }
    parts = next;
  }
  return parts.filter(([pa, pb]) => pb - pa > 0.05);
}

const seg = (e: Edge, a: number, b: number, kind: WallSeg["kind"], rooms: string[]): WallSeg =>
  e.o === "h" ? { x1: a, z1: e.c, x2: b, z2: e.c, kind, rooms } : { x1: e.c, z1: a, x2: e.c, z2: b, kind, rooms };

const pair = (a: string, b: string) => [a, b].sort().join("|");
/** Shared walls with no door, and open-plan connections with no wall at all. */
const NO_DOOR = new Set(["garage|study", "bedroom2|bedroom3", "bedroom3|master", "bathroom|ensuite", "bathroom|master"]);
const OPEN_PLAN = new Set(["kitchen|living"]);
export const DOOR_W = 0.9;

export function wallsForFloor(rooms: RoomSpec[], extras: Extra[]): WallSeg[] {
  const out: WallSeg[] = [];
  const edges = rooms.flatMap(edgesOf);
  const openings = extras.filter((x) => x.kind === "entrance" || x.kind === "garage_door");
  for (const e of edges) {
    const shared: [number, number][] = [];
    for (const o of edges) {
      if (o.room.id === e.room.id || o.o !== e.o || Math.abs(o.c - e.c) > EPS || o.side === e.side) continue;
      const a = Math.max(e.a, o.a), b = Math.min(e.b, o.b);
      if (b - a <= EPS) continue;
      shared.push([a, b]);
      if (e.room.id < o.room.id) {
        const key = pair(e.room.id, o.room.id);
        if (OPEN_PLAN.has(key)) continue;
        const len = b - a;
        if (!NO_DOOR.has(key) && len >= 1.4) {
          const mid = (a + b) / 2;
          out.push(seg(e, a, mid - DOOR_W / 2, "interior", [e.room.id, o.room.id]));
          out.push(seg(e, mid + DOOR_W / 2, b, "interior", [e.room.id, o.room.id]));
        } else {
          out.push(seg(e, a, b, "interior", [e.room.id, o.room.id]));
        }
      }
    }
    // exterior parts, minus the window and any outside doors
    const cuts: [number, number][] = [...shared];
    for (const x of openings) {
      if (e.o === "h" && x.h === 0 && Math.abs(x.y - e.c) < EPS) cuts.push([x.x, x.x + x.w]);
    }
    const f = FACING_SIDE[e.room.window_facing];
    let win: [number, number] | null = null;
    if (f && f.o === e.o && f.side === e.side && e.room.window_m2 > 0) {
      const len = Math.min(e.room.window_m2 / 1.4, (e.b - e.a) * 0.7);
      const mid = (e.a + e.b) / 2;
      win = [mid - len / 2, mid + len / 2];
    }
    for (const [a, b] of subtract(e.a, e.b, cuts)) {
      if (win && win[0] < b && win[1] > a) {
        for (const [pa, pb] of subtract(a, b, [win])) out.push(seg(e, pa, pb, "exterior", [e.room.id]));
        out.push(seg(e, Math.max(a, win[0]), Math.min(b, win[1]), "window", [e.room.id]));
      } else {
        out.push(seg(e, a, b, "exterior", [e.room.id]));
      }
    }
  }
  return out;
}
