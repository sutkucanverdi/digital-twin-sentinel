import { setSpeed } from "../api";
import { fmtDay, fmtPower, fmtTime } from "../format";
import type { House, Snapshot, WorkMode } from "../types";

const SPEEDS = [0, 1, 10, 60, 300, 900];

const MODES: { id: WorkMode; icon: string; label: string; hint: string }[] = [
  { id: "home", icon: "🏠", label: "Smart Home", hint: "Rooms, comfort, energy and device controls" },
  { id: "network", icon: "🛡", label: "Network & Security", hint: "VLAN zones, firewall policy and live flows" },
  { id: "lab", icon: "🧪", label: "Scenario Lab", hint: "Inject physical faults and simulated cyber attacks" },
];

export function Header({ house, snapshot, connected, mode, onMode }: {
  house: House;
  snapshot: Snapshot | null;
  connected: boolean;
  mode: WorkMode;
  onMode: (m: WorkMode) => void;
}) {
  const o = snapshot?.outdoor ?? {};
  const b = snapshot?.boiler;
  const outdoorTip = [
    o.temperature != null ? `Outdoor ${o.temperature.toFixed(1)}°C, ${o.humidity ?? "–"}% RH, solar ${o.irradiance ?? 0} W/m²` : null,
    b ? `Boiler: ${b.gas_kw.toFixed(1)} kW gas (${b.flow_temp.toFixed(0)}°C flow, ${b.gas_m3.toFixed(2)} m³)` : null,
    snapshot ? `Electricity: ${fmtPower(snapshot.totals.power_w)} (${snapshot.totals.electricity_kwh.toFixed(1)} kWh)` : null,
  ].filter(Boolean).join(" · ");

  return (
    <header className="header glass">
      <div className="brand" title={`${house.name}: ${house.description}`}>
        <span className="logo" aria-hidden="true">⌂</span>
        <h1>Digital Twin Sentinel</h1>
      </div>

      <nav className="segmented mode-switcher" aria-label="Work mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={mode === m.id ? "active" : ""}
            onClick={() => onMode(m.id)}
            title={m.hint}
          >
            <span aria-hidden="true">{m.icon}</span> {m.label}
          </button>
        ))}
      </nav>

      <div className="header-meta">
        <div className="header-chip" title="Simulated house clock (UTC)">
          <span className="muted">Time</span>
          <b>{snapshot?.ts ? `${fmtDay(snapshot.ts)} · ${fmtTime(snapshot.ts)}` : "–"}</b>
        </div>
        <div className="header-chip" title={outdoorTip || "Outdoor weather"}>
          <span className="muted">Out</span>
          <b>{o.temperature != null ? `${o.temperature.toFixed(1)}°C` : "–"}</b>
          {o.humidity != null && <span className="muted">{o.humidity}%</span>}
        </div>
      </div>

      <div className="header-right">
        <div className="segmented speed-ctrl" aria-label="Simulation speed">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              className={snapshot?.speed === s ? "active" : ""}
              onClick={() => setSpeed(s)}
              title={s === 0 ? "Pause simulation" : `1 real second = ${s} simulated seconds`}
            >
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
  let cls = "on";
  let label = "Live";
  if (!connected) {
    cls = "off";
    label = "Offline";
  } else if (link && !link.broker_connected) {
    cls = "off";
    label = "No broker";
  } else if (link && !link.house_online) {
    cls = "warn";
    label = "House offline";
  }

  const detail = link?.transport === "mqtt"
    ? `MQTT${link.secure ? " over TLS 1.3" : ""} · ${link.msg_rate.toFixed(0)} msg/s`
    : "In-process bus · ACL enforced";

  return (
    <span className={`conn-badge ${cls}`} title={`Twin ⇄ House link: ${detail}`}>
      <span className="conn-dot" aria-hidden="true" />
      <span>{label}</span>
      {link?.secure ? <span className="tls">🔒 TLS</span> : <span className="muted">ACL</span>}
    </span>
  );
}
