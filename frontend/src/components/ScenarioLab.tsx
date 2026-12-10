import { useEffect, useState } from "react";
import { clearFaults, injectFault } from "../api";
import type { FaultKind, House } from "../types";

const FAULT_LABEL: Record<FaultKind, string> = {
  window_open: "Window left open",
  hvac_degraded: "Heat pump degraded (refrigerant leak)",
};

export function ScenarioLab({ house, selected, faults }: {
  house: House;
  selected: string;
  faults: Record<string, FaultKind[]>;
}) {
  const [room, setRoom] = useState(selected);
  useEffect(() => setRoom(selected), [selected]);
  const [reveal, setReveal] = useState(false);
  const names = Object.fromEntries(house.rooms.map((r) => [r.id, r.name]));
  const active = Object.entries(faults);

  return (
    <section className="card lab">
      <div className="card-head">
        <h2>Scenario lab</h2>
      </div>
      <p className="muted">
        Break something in the <b>physical</b> house. The twin isn't told: it has to notice from sensor data alone.
      </p>
      <div className="lab-row">
        <select value={room} onChange={(e) => setRoom(e.target.value)}>
          {house.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <button onClick={() => injectFault(room, "window_open")}>🪟 Open window</button>
        <button onClick={() => injectFault(room, "hvac_degraded")}>🛠 Degrade heat pump</button>
        <button className="ghost" onClick={() => clearFaults()}>Fix everything</button>
      </div>
      <div className="lab-truth">
        <label>
          <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} /> Reveal ground truth
        </label>
        {reveal && (
          active.length === 0
            ? <span className="muted">No hidden faults.</span>
            : <ul>{active.flatMap(([rid, kinds]) => kinds.map((k) => <li key={rid + k}>{names[rid]}: {FAULT_LABEL[k]}</li>))}</ul>
        )}
        {!reveal && active.length > 0 && <span className="muted">{active.length} hidden fault(s) active</span>}
      </div>
    </section>
  );
}
