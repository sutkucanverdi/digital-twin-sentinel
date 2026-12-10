import { useEffect, useState } from "react";
import { clearFaults, injectFault, setAttack } from "../api";
import type { House } from "../types";

const FAULT_LABEL: Record<string, string> = {
  window_open: "Window left open",
  radiator_air: "Air trapped in the radiator",
};
const ATTACK_ICON: Record<string, string> = {
  port_scan: "📡", camera_phone_home: "📹", exfiltration: "📤",
  rogue_device: "👤", lateral_movement: "🦠", command_replay: "🔁",
};

export function ScenarioLab({ house, selected, faults }: {
  house: House;
  selected: string;
  faults: Record<string, string[]>;
}) {
  const [room, setRoom] = useState(selected);
  useEffect(() => setRoom(selected), [selected]);
  const [reveal, setReveal] = useState(false);
  const names = Object.fromEntries(house.rooms.map((r) => [r.id, r.name]));
  const attacks = new Set(faults.network ?? []);
  const roomFaults = Object.entries(faults).filter(([rid]) => rid !== "network");
  const hidden = roomFaults.reduce((n, [, k]) => n + k.length, 0);

  return (
    <section className="card lab">
      <div className="card-head">
        <h2>Scenario lab</h2>
        <button className="ghost small" onClick={() => clearFaults()}>Reset all</button>
      </div>

      <h3>Physical faults</h3>
      <p className="muted small">Break something in the house. The twin isn't told: it has to notice from sensor data alone.</p>
      <div className="lab-row">
        <select value={room} onChange={(e) => setRoom(e.target.value)}>
          {house.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <button onClick={() => injectFault(room, "window_open")}>🪟 Open window / door</button>
        <button onClick={() => injectFault(room, "radiator_air")}>🫧 Air in radiator</button>
      </div>
      <div className="lab-truth">
        <label>
          <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} /> Reveal ground truth
        </label>
        {reveal && (
          hidden === 0
            ? <span className="muted">No hidden faults.</span>
            : <ul>{roomFaults.flatMap(([rid, kinds]) => kinds.map((k) => <li key={rid + k}>{names[rid]}: {FAULT_LABEL[k] ?? k}</li>))}</ul>
        )}
        {!reveal && hidden > 0 && <span className="muted">{hidden} hidden fault(s) active</span>}
      </div>

      <h3>Cyber attacks</h3>
      <p className="muted small">Play the attacker. The house only produces the traffic and commands an attacker would; the firewall, broker ACL, signed commands and the twin's intrusion detection respond.</p>
      <div className="attack-grid">
        {Object.entries(house.attacks).map(([kind, a]) => {
          const on = attacks.has(kind);
          return (
            <button key={kind} className={`attack ${on ? "on" : ""}`} title={a.detail} onClick={() => setAttack(kind, !on)}>
              <span className="attack-icon">{ATTACK_ICON[kind] ?? "⚠"}</span>
              <span>
                <b>{a.name}</b>
                <span className="muted small">{on ? "running · click to stop" : a.detail}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
