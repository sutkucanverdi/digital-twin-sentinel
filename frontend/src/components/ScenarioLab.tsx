import { useEffect, useState } from "react";
import { clearFaults, injectFault, setAttack } from "../api";
import type { FaultKind, House, Selection } from "../types";
import { CollapsibleSection, SummaryBanner, usePanelSections } from "./Collapsible";

const FAULT_LABEL: Record<string, string> = {
  window_open: "Window left open",
  radiator_air: "Air trapped in the radiator",
};

const ATTACK_META: Record<string, { icon: string; defense: string }> = {
  port_scan: {
    icon: "📡",
    defense: "Firewall blocks cross-VLAN probes + IDS flags port scan",
  },
  camera_phone_home: {
    icon: "📹",
    defense: "Firewall blocks it — cameras have no internet access",
  },
  exfiltration: {
    icon: "📤",
    defense: "Firewall allows HTTPS — only the twin's IDS catches the upload spike",
  },
  rogue_device: {
    icon: "👤",
    defense: "Broker login denies unknown client + IDS flags unknown device",
  },
  lateral_movement: {
    icon: "🦠",
    defense: "Client isolation blocks IoT → IoT + broker ACL refuses publish",
  },
  command_replay: {
    icon: "🔁",
    defense: "Lock checks HMAC signature & counter and refuses the replay",
  },
};

export function ScenarioLab({ house, selected, faults, onStarted }: {
  house: House;
  selected: string;
  faults: Record<string, string[]>;
  onStarted?: (target: Selection) => void;
}) {
  const [room, setRoom] = useState(selected);
  useEffect(() => setRoom(selected), [selected]);
  const [reveal, setReveal] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [sections, toggleSection] = usePanelSections("lab", {
    faults: true,
    attacks: true,
  });

  useEffect(() => {
    if (!feedback) return;
    const t = window.setTimeout(() => setFeedback(null), 3200);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const names = Object.fromEntries(house.rooms.map((r) => [r.id, r.name]));
  const attacks = new Set(faults.network ?? []);
  const roomFaults = Object.entries(faults).filter(([rid]) => rid !== "network");
  const hidden = roomFaults.reduce((n, [, k]) => n + k.length, 0);
  const totalActive = hidden + attacks.size;

  const startFault = async (kind: FaultKind) => {
    await injectFault(room, kind);
    setFeedback(`Injected “${FAULT_LABEL[kind] ?? kind}” in ${names[room] ?? room}`);
    onStarted?.({ type: "room", id: room });
  };

  const toggleAttack = async (kind: string, deviceId: string, running: boolean) => {
    await setAttack(kind, !running);
    if (!running) {
      const known = house.devices.some((d) => d.id === deviceId);
      onStarted?.({ type: "device", id: known ? deviceId : "router" });
    }
  };

  const summaryText = totalActive === 0
    ? "Ready — no physical faults or cyber attacks active"
    : `${totalActive} active ${totalActive === 1 ? "scenario" : "scenarios"} — ${hidden} physical ${hidden === 1 ? "fault" : "faults"} · ${attacks.size} cyber ${attacks.size === 1 ? "attack" : "attacks"}`;

  return (
    <div className="panel-stack lab">
      <SummaryBanner
        tone={attacks.size > 0 ? "alert" : hidden > 0 ? "warning" : "ok"}
        icon={attacks.size > 0 ? "🛡" : hidden > 0 ? "🧪" : "✓"}
        text={summaryText}
        subtext="Inject a fault or attack below and watch the digital twin detect and defend in real time."
      />

      {totalActive > 0 && (
        <div className="action-bar">
          <button type="button" className="danger action-main" onClick={() => clearFaults()}>
            Reset all scenarios ({totalActive})
          </button>
        </div>
      )}

      <CollapsibleSection
        title="Physical faults"
        open={sections.faults}
        onToggle={() => toggleSection("faults")}
        badge={hidden > 0 ? `${hidden} active` : "2 tests"}
        badgeTone={hidden > 0 ? "warning" : "neutral"}
      >
        <p className="panel-note">
          Break something in the house. The twin is not told — it must diagnose the fault from sensor readings and its thermal model.
        </p>
        <div className="lab-row">
          <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Target room">
            {house.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <div className="action-bar">
          <button type="button" className="primary action-main" onClick={() => startFault("window_open")}>
            🪟 Open window
          </button>
          <button type="button" className="action-secondary" onClick={() => startFault("radiator_air")}>
            🫧 Air in radiator
          </button>
        </div>
        {feedback && <div className="action-feedback" role="status">✓ {feedback}</div>}
        <div className="lab-truth">
          <label>
            <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} />
            <span>Reveal ground truth</span>
          </label>
          {reveal && (
            hidden === 0
              ? <span className="muted">No active physical faults.</span>
              : (
                <ul>
                  {roomFaults.flatMap(([rid, kinds]) =>
                    kinds.map((k) => <li key={rid + k}>{names[rid] ?? rid}: {FAULT_LABEL[k] ?? k}</li>)
                  )}
                </ul>
              )
          )}
          {!reveal && hidden > 0 && (
            <span className="muted">{hidden} active physical fault{hidden === 1 ? "" : "s"} hidden</span>
          )}
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title="Cyber attacks"
        open={sections.attacks}
        onToggle={() => toggleSection("attacks")}
        badge={attacks.size > 0 ? `${attacks.size} running` : `${Object.keys(house.attacks).length} attacks`}
        badgeTone={attacks.size > 0 ? "alert" : "neutral"}
      >
        <p className="panel-note">
          Play the attacker. The house produces realistic traffic and commands while the firewall, broker ACL, signatures, and IDS defend it.
        </p>
        <div className="attack-list">
          {Object.entries(house.attacks).map(([kind, a]) => {
            const on = attacks.has(kind);
            const meta = ATTACK_META[kind];
            return (
              <button
                key={kind}
                type="button"
                className={`attack-card ${on ? "on" : ""}`}
                onClick={() => toggleAttack(kind, a.device, on)}
              >
                <div className="attack-card-top">
                  <span className="attack-title">
                    <span className="attack-icon" aria-hidden="true">{meta?.icon ?? "⚠"}</span>
                    <b>{a.name}</b>
                  </span>
                  <span className={`pill ${on ? "alert" : ""}`}>{on ? "Running · Stop" : "Run"}</span>
                </div>
                <p className="attack-desc">{a.detail}</p>
                {meta?.defense && (
                  <p className="attack-defense">
                    <span className="muted">Expected defense:</span> {meta.defense}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      </CollapsibleSection>
    </div>
  );
}
