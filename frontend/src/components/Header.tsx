import { setSpeed } from "../api";
import { fmtDay, fmtPower, fmtTime } from "../format";
import type { House, Snapshot } from "../types";

const SPEEDS = [0, 1, 10, 60, 300, 900];

export function Header({ house, snapshot, connected }: { house: House; snapshot: Snapshot | null; connected: boolean }) {
  const o = snapshot?.outdoor ?? {};
  const b = snapshot?.boiler;
  return (
    <header className="header">
      <div className="brand">
        <span className="logo">⌂</span>
        <div>
          <h1>Smart Home Digital Twin</h1>
          <p className="muted">Live virtual replica of a {house.name}: {house.description}</p>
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
          <span className="label">Combi boiler</span>
          <span className="value" title="Gas burnt now · flow temperature · gas used since start">
            {b ? <>{b.firing ? "🔥" : "○"} {b.gas_kw.toFixed(1)} kW gas · {b.flow_temp.toFixed(0)}°C · {b.gas_m3.toFixed(2)} m³</> : "–"}
          </span>
        </div>
        <div className="stat">
          <span className="label">Electricity</span>
          <span className="value">
            {snapshot ? fmtPower(snapshot.totals.power_w) : "–"} · {snapshot?.totals.electricity_kwh.toFixed(1) ?? "–"} kWh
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
        <LinkStatus snapshot={snapshot} connected={connected} />
      </div>
    </header>
  );
}

function LinkStatus({ snapshot, connected }: { snapshot: Snapshot | null; connected: boolean }) {
  const link = snapshot?.link;
  let cls = "on", text = "live";
  if (!connected) [cls, text] = ["off", "twin service offline"];
  else if (link && !link.broker_connected) [cls, text] = ["off", "broker unreachable"];
  else if (link && !link.house_online) [cls, text] = ["warn", "house offline"];
  const detail = link?.transport === "mqtt"
    ? `MQTT${link.secure ? " over TLS" : ""} · ${link.msg_rate.toFixed(0)} msg/s`
    : "in-process bus · ACL enforced";
  return (
    <span className={`conn ${cls}`} title="Twin ⇄ house link">
      ● {text} <span className="muted">· {detail}</span>{link?.secure && <span className="tls" title="TLS 1.3, per-device accounts">🔒</span>}
    </span>
  );
}
