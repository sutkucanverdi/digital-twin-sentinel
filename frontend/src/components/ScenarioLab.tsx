import { useEffect, useState } from "react";
import { clearFaults, injectFault, setAttack } from "../api";
import type { FaultKind, House, Selection } from "../types";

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

  const names = Object.fromEntries(house.rooms.map((r) => [r.id, r.name]));
  const attacks = new Set(faults.network ?? []);
  const roomFaults = Object.entries(faults).filter(([rid]) => rid !== "network");
  const hidden = roomFaults.reduce((n, [, k]) => n + k.length, 0);
  const anyActive = hidden > 0 || attacks.size > 0;

  const startFault = async (kind: FaultKind) => {
    await injectFault(room, kind);
    onStarted?.({ type: "room", id: room });
  };

  const toggleAttack = async (kind: string, deviceId: string, running: boolean) => {
    await setAttack(kind, !running);
    if (!running) {
      const known = house.devices.some((d) => d.id === deviceId);
      onStarted?.({ type: "device", id: known ? deviceId : "router" });
    }
  };

  return (
    <section className="card lab">
      <div className="card-head">
        <div>
          <h2>Scenario Lab</h2>
          <p className="muted small">Inject faults or attacks and watch the digital twin respond in real time.</p>
        </div>
        <button type="button" className="ghost small" disabled={!anyActive} onClick={() => clearFaults()}>
          Reset all
        </button>
      </div>

      <div className="lab-section">
        <h3>Physical faults</h3>
        <p className="muted small">
          Break something in the house. The twin is not told — it must diagnose the fault from sensor readings and its thermal model.
        </p>
        <div className="lab-row">
          <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Target room">
            {house.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          <button type="button" onClick={() => startFault("window_open")}>🪟 Open window</button>
          <button type="button" onClick={() => startFault("radiator_air")}>🫧 Air in radiator</button>
        </div>
        <div className="lab-truth">
          <label>
            <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} /> Reveal ground truth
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
          {!reveal && hidden > 0 && <span className="muted">{hidden} active physical fault{hidden === 1 ? "" : "s"}</span>}
        </div>
      </div>

      <div className="lab-section">
        <h3>Cyber attacks</h3>
        <p className="muted small">
          Play the attacker. The house produces realistic traffic and commands while the firewall, broker ACL, signatures and IDS defend it.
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
      </div>
    </section>
  );
}
