import { setSpeed } from "../api";
import { fmtDay, fmtPower, fmtTime } from "../format";
import type { Snapshot } from "../types";

const SPEEDS = [0, 1, 10, 60, 300, 900];

export function Header({ snapshot, connected }: { snapshot: Snapshot | null; connected: boolean }) {
  const o = snapshot?.outdoor ?? {};
  return (
    <header className="header">
      <div className="brand">
        <span className="logo">⌂</span>
        <div>
          <h1>Smart Home Digital Twin</h1>
          <p className="muted">Live virtual replica of a simulated 6-room house</p>
        </div>
      </div>

      <div className="header-stats">
        <div className="stat">
          <span className="label">Simulated time</span>
          <span className="value">{snapshot?.ts ? `${fmtDay(snapshot.ts)} · ${fmtTime(snapshot.ts)}` : "–"}</span>
        </div>
        <div className="stat">
          <span className="label">Outdoor</span>
          <span className="value">
            {o.temperature?.toFixed(1) ?? "–"}°C · {o.humidity ?? "–"}% · ☀ {o.irradiance ?? 0} W/m²
          </span>
        </div>
        <div className="stat">
          <span className="label">House load</span>
          <span className="value">
            {snapshot ? fmtPower(snapshot.totals.power_w) : "–"} · {snapshot?.totals.energy_kwh.toFixed(1) ?? "–"} kWh
          </span>
        </div>
      </div>

      <div className="speed">
        <span className="label">Speed</span>
        <div className="segmented">
          {SPEEDS.map((s) => (
            <button key={s} className={snapshot?.speed === s ? "active" : ""} onClick={() => setSpeed(s)}
              title={s === 0 ? "Pause" : `1 real second = ${s} simulated seconds`}>
              {s === 0 ? "❚❚" : `${s}×`}
            </button>
          ))}
        </div>
        <span className={`conn ${connected ? "on" : "off"}`}>{connected ? "● live" : "● offline"}</span>
      </div>
    </header>
  );
}
