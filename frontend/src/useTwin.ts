import { useEffect, useState } from "react";
import type { HistoryPoint, House, Snapshot } from "./types";

const MAX_POINTS_PER_ROOM = 24 * 60;

export type History = Record<string, HistoryPoint[]>;

function groupByRoom(points: HistoryPoint[], into: History = {}): History {
  const next: History = { ...into };
  const copied = new Set<string>();
  for (const p of points) {
    if (!copied.has(p.room)) {
      next[p.room] = [...(next[p.room] ?? [])];
      copied.add(p.room);
    }
    next[p.room].push(p);
  }
  for (const room of Object.keys(next)) {
    if (next[room].length > MAX_POINTS_PER_ROOM) next[room] = next[room].slice(-MAX_POINTS_PER_ROOM);
  }
  return next;
}

/** Live connection to the twin: one WebSocket, auto-reconnecting. */
export function useTwin() {
  const [house, setHouse] = useState<House | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [history, setHistory] = useState<History>({});
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry: number | undefined;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === "init") {
          setHouse(msg.house);
          setHistory(groupByRoom(msg.history));
          setSnapshot(msg.snapshot);
        } else if (msg.type === "update") {
          setSnapshot(msg.snapshot);
          if (msg.points.length) setHistory((h) => groupByRoom(msg.points, h));
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (!closed) retry = window.setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      ws?.close();
    };
  }, []);

  return { house, snapshot, history, connected };
}
