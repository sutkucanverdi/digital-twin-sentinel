import { useEffect, useMemo, useRef, useState } from "react";
import { clearFaults, setAttack } from "../api";
import { fmtDuration, fmtTime } from "../format";
import type { Alert, House, Selection, Snapshot } from "../types";

interface AttackItem {
  id: string;
  type: "attack";
  kind: string;
}

interface FaultItem {
  id: string;
  type: "fault";
  roomId: string;
  faultKind: string;
}

type ScenarioItem = AttackItem | FaultItem;

interface TrackMeta {
  seq: number;
  startedTs: number | null;
  startTemp?: number;
  startHumidity?: number;
  startRejected: number;
}

interface StepState {
  num: string;
  title: string;
  detail: string;
  meta?: string;
  status: "pending" | "done" | "warn";
}

const PREFERRED_ALERT_KIND: Record<string, string[]> = {
  port_scan: ["ids_scan", "ids_blocked"],
  camera_phone_home: ["ids_camera_wan", "ids_blocked"],
  exfiltration: ["ids_volume", "ids_new_dest"],
  rogue_device: ["ids_unknown", "ids_blocked"],
  lateral_movement: ["forged_command", "ids_blocked", "ids_new_dest"],
  command_replay: ["forged_command"],
};

function findMatchingAttackAlert(kind: string, deviceId: string, isRogue: boolean, alerts: Alert[]): Alert | undefined {
  const preferred = PREFERRED_ALERT_KIND[kind] ?? [];
  const matches = alerts.filter((a) => {
    if (a.resolved_at != null) return false;
    if (isRogue) return a.kind === "ids_unknown" || (a.device ?? "").startsWith("unknown:") || a.device === deviceId;
    if (kind === "command_replay") return a.kind === "forged_command" || a.device === deviceId;
    return a.device === deviceId || (preferred.includes(a.kind) && a.device === deviceId);
  });
  if (!matches.length) return undefined;
  for (const k of preferred) {
    const hit = matches.find((a) => a.kind === k);
    if (hit) return hit;
  }
  return matches[0];
}

function detectionTiming(alertStartedAt: number, scenarioStartedTs: number | null): string {
  if (scenarioStartedTs != null && alertStartedAt >= scenarioStartedTs) {
    const diff = alertStartedAt - scenarioStartedTs;
    return diff < 60 ? "in < 1 min" : `in ${fmtDuration(diff)}`;
  }
  return `at ${fmtTime(alertStartedAt)}`;
}

/** Start time of the scenario as this page saw it; unknown if the page opened after the twin had already detected it. */
function triggerMeta(startedTs: number | null | undefined, alertStartedAt: number | undefined): string | undefined {
  if (startedTs == null) return undefined;
  if (alertStartedAt != null && alertStartedAt < startedTs) return "already running";
  return fmtTime(startedTs);
}

export function StoryBar({ house, snapshot, onInspect, onOpenNetwork }: {
  house: House;
  snapshot: Snapshot | null;
  onInspect: (s: Selection) => void;
  onOpenNetwork: () => void;
}) {
  const metaRef = useRef<Record<string, TrackMeta>>({});
  const seqRef = useRef(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const items = useMemo<ScenarioItem[]>(() => {
    const faults = snapshot?.faults ?? {};
    const out: ScenarioItem[] = [];
    for (const kind of faults.network ?? []) {
      out.push({ id: `attack:${kind}`, type: "attack", kind });
    }
    for (const [roomId, kinds] of Object.entries(faults)) {
      if (roomId === "network") continue;
      for (const faultKind of kinds) {
        out.push({ id: `fault:${roomId}:${faultKind}`, type: "fault", roomId, faultKind });
      }
    }
    return out;
  }, [snapshot?.faults]);

  // Synchronize tracking metadata and focus the newest active scenario.
  useEffect(() => {
    const currentIds = new Set(items.map((x) => x.id));
    let newestAdded: string | null = null;

    for (const key of Object.keys(metaRef.current)) {
      if (!currentIds.has(key)) delete metaRef.current[key];
    }

    for (const item of items) {
      if (!metaRef.current[item.id]) {
        seqRef.current += 1;
        const roomLive = item.type === "fault" ? snapshot?.rooms[item.roomId] : undefined;
        metaRef.current[item.id] = {
          seq: seqRef.current,
          startedTs: snapshot?.ts ?? null,
          startTemp: roomLive?.temperature,
          startHumidity: roomLive?.humidity,
          startRejected: snapshot?.security?.rejected_commands ?? 0,
        };
        newestAdded = item.id;
      }
    }

    if (newestAdded) {
      setSelectedId(newestAdded);
    } else if (selectedId && !currentIds.has(selectedId)) {
      setSelectedId(null);
    }
  }, [items, selectedId, snapshot?.ts, snapshot?.rooms, snapshot?.security?.rejected_commands]);

  if (!items.length || !snapshot) return null;

  // Sort most-recent first.
  const ordered = [...items].sort((a, b) => (metaRef.current[b.id]?.seq ?? 0) - (metaRef.current[a.id]?.seq ?? 0));
  const activeIdx = Math.max(0, ordered.findIndex((x) => x.id === selectedId));
  const current = ordered[activeIdx] ?? ordered[0];
  const meta = metaRef.current[current.id];

  const cycle = (delta: number) => {
    const next = (activeIdx + delta + ordered.length) % ordered.length;
    setSelectedId(ordered[next].id);
  };

  let badgeLabel = "";
  let headline = "";
  let steps: StepState[] = [];
  let inspectTarget: Selection;
  let stopAction: () => Promise<unknown>;

  if (current.type === "attack") {
    const info = house.attacks[current.kind];
    const deviceId = info?.device ?? "";
    const knownDevice = house.devices.find((d) => d.id === deviceId);
    const isRogue = current.kind === "rogue_device" || deviceId.startsWith("unknown:");

    badgeLabel = "Cyber attack";
    headline = info?.name ?? current.kind;
    inspectTarget = knownDevice ? { type: "device", id: knownDevice.id } : { type: "device", id: "router" };
    stopAction = () => setAttack(current.kind, false);

    const blockedMatches = snapshot.network.blocked.filter((b) =>
      isRogue
        ? b.src.startsWith("unknown:") || b.src === deviceId
        : b.src === deviceId || b.dst === deviceId
    );
    const totalRejected = snapshot.security?.rejected_commands ?? 0;
    const rejectedDelta = Math.max(0, totalRejected - (meta?.startRejected ?? 0));
    const secAlerts = snapshot.security?.active ?? [];
    const matchingAlert = findMatchingAttackAlert(current.kind, deviceId, isRogue, secAlerts)
      ?? findMatchingAttackAlert(current.kind, deviceId, isRogue, snapshot.alerts);
    const secLogHit = (snapshot.security?.log ?? []).some((l) =>
      (isRogue ? l.device.startsWith("unknown:") : l.device === deviceId)
      && (meta?.startedTs == null || l.ts >= meta.startedTs - 60)
    );

    let defenseStep: StepState;
    if (current.kind === "exfiltration") {
      defenseStep = {
        num: "②",
        title: "Defense",
        detail: "Firewall allowed it (HTTPS)",
        meta: "vendor cloud port",
        status: "warn",
      };
    } else if (current.kind === "lateral_movement") {
      const done = blockedMatches.length > 0 || rejectedDelta > 0 || totalRejected > 0 || secLogHit || !!matchingAlert;
      let detail = "Checking isolation & broker ACL…";
      if (blockedMatches.length > 0 && (rejectedDelta > 0 || totalRejected > 0)) {
        detail = `Firewall blocked ${blockedMatches.length} · ACL refused`;
      } else if (rejectedDelta > 0 || totalRejected > 0) {
        detail = `Broker ACL refused (${Math.max(rejectedDelta, totalRejected)}×)`;
      } else if (blockedMatches.length > 0) {
        detail = `Firewall blocked ${blockedMatches.length} conn.`;
      } else if (done) {
        detail = "Broker ACL refused publish";
      }
      defenseStep = { num: "②", title: "Defense", detail, status: done ? "done" : "pending" };
    } else if (current.kind === "command_replay") {
      const done = rejectedDelta > 0 || totalRejected > 0 || secLogHit || !!matchingAlert;
      defenseStep = {
        num: "②",
        title: "Defense",
        detail: done
          ? `Signature / counter refused (${Math.max(1, rejectedDelta || totalRejected)}×)`
          : "Checking command signature…",
        status: done ? "done" : "pending",
      };
    } else if (current.kind === "rogue_device") {
      const done = blockedMatches.length > 0 || rejectedDelta > 0 || secLogHit || !!matchingAlert;
      defenseStep = {
        num: "②",
        title: "Defense",
        detail: blockedMatches.length > 0
          ? `Firewall blocked ${blockedMatches.length} · login denied`
          : done
            ? "Broker login denied unknown client"
            : "Checking broker login & firewall…",
        status: done ? "done" : "pending",
      };
    } else {
      const done = blockedMatches.length > 0;
      defenseStep = {
        num: "②",
        title: "Defense",
        detail: done
          ? `Firewall blocked ${blockedMatches.length} connection${blockedMatches.length === 1 ? "" : "s"}`
          : "Monitoring firewall rules…",
        status: done ? "done" : "pending",
      };
    }

    const detectStep: StepState = matchingAlert
      ? {
        num: "③",
        title: "Twin detects",
        detail: matchingAlert.title,
        meta: detectionTiming(matchingAlert.started_at, meta?.startedTs ?? null),
        status: "done",
      }
      : {
        num: "③",
        title: "Twin detects",
        detail: "Analysing device profile…",
        status: "pending",
      };

    steps = [
      {
        num: "①",
        title: "Triggered",
        detail: headline,
        meta: triggerMeta(meta?.startedTs, matchingAlert?.started_at),
        status: "done",
      },
      defenseStep,
      detectStep,
    ];
  } else {
    const roomSpec = house.rooms.find((r) => r.id === current.roomId);
    const roomName = roomSpec?.name ?? current.roomId;
    const roomLive = snapshot.rooms[current.roomId];
    const faultText = current.faultKind === "window_open"
      ? `Window open in ${roomName}`
      : current.faultKind === "radiator_air"
        ? `Air in radiator in ${roomName}`
        : `${current.faultKind} in ${roomName}`;

    badgeLabel = "Physical fault";
    headline = faultText;
    inspectTarget = { type: "room", id: current.roomId };
    stopAction = () => clearFaults(current.roomId);

    const matchingAlert = snapshot.alerts.find(
      (a) => a.resolved_at == null && a.room === current.roomId && !a.device
    );

    const dT = roomLive && meta?.startTemp != null ? roomLive.temperature - meta.startTemp : 0;
    const dH = roomLive && meta?.startHumidity != null ? roomLive.humidity - meta.startHumidity : 0;
    const qDist = roomLive?.q_dist_w ?? 0;
    const sensorMoved = Math.abs(dT) >= 0.2 || Math.abs(dH) >= 2 || Math.abs(qDist) >= 150 || !!matchingAlert;

    let sensorDetail = "Reading room sensors…";
    if (roomLive) {
      const tempPart = Math.abs(dT) >= 0.1
        ? `${dT > 0 ? "+" : ""}${dT.toFixed(1)}°C (${roomLive.temperature.toFixed(1)}°C)`
        : `${roomLive.temperature.toFixed(1)}°C`;
      const extraPart = Math.abs(qDist) >= 80
        ? `${qDist > 0 ? "+" : ""}${Math.round(qDist)} W`
        : `${roomLive.humidity.toFixed(0)}% RH`;
      sensorDetail = `${tempPart} · ${extraPart}`;
    }

    steps = [
      {
        num: "①",
        title: "Triggered",
        detail: faultText,
        meta: triggerMeta(meta?.startedTs, matchingAlert?.started_at),
        status: "done",
      },
      {
        num: "②",
        title: "Sensors report",
        detail: sensorDetail,
        status: sensorMoved ? "done" : "pending",
      },
      matchingAlert
        ? {
          num: "③",
          title: "Twin detects",
          detail: matchingAlert.title,
          meta: detectionTiming(matchingAlert.started_at, meta?.startedTs ?? null),
          status: "done",
        }
        : {
          num: "③",
          title: "Twin detects",
          detail: "Comparing thermal model…",
          status: "pending",
        },
    ];
  }

  const handleStop = async () => {
    setBusy(true);
    try {
      await stopAction();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`story-bar glass ${current.type}`} aria-label="Active scenario progress">
      <div className="story-head">
        <div className="story-title">
          <span className={`story-badge ${current.type}`}>{badgeLabel}</span>
          {ordered.length > 1 && (
            <span className="story-switcher">
              <button type="button" onClick={() => cycle(-1)} aria-label="Previous scenario">‹</button>
              <span>{activeIdx + 1}/{ordered.length}</span>
              <button type="button" onClick={() => cycle(1)} aria-label="Next scenario">›</button>
            </span>
          )}
        </div>
        <div className="story-actions">
          <button type="button" onClick={() => onInspect(inspectTarget)}>Inspect</button>
          {current.type === "attack" && (
            <button type="button" onClick={onOpenNetwork}>Open network log</button>
          )}
          <button type="button" className="danger" disabled={busy} onClick={handleStop}>Stop</button>
        </div>
      </div>

      <ol className="story-steps">
        {steps.map((s) => (
          <li key={s.num} className={`story-step ${s.status}`}>
            <div className="story-step-top">
              <span className="story-step-label">
                <span className="story-dot">{s.status === "done" ? "✓" : s.status === "warn" ? "!" : "○"}</span>
                <b>{s.num} {s.title}</b>
              </span>
              {s.meta && <span className="story-step-meta muted small">{s.meta}</span>}
            </div>
            <span className="story-step-detail" title={s.detail}>{s.detail}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
