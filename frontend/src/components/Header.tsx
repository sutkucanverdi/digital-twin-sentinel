import { useEffect, useRef } from "react";
import { fmtDay, fmtPower, fmtTime } from "../format";
import type { House, Snapshot, WorkMode } from "../types";

const SPEED_OPTIONS: { value: number; label: string; detail: string }[] = [
  { value: 1, label: "Real time", detail: "1× · 1 sec / s" },
  { value: 10, label: "10 s / s", detail: "10× simulated" },
  { value: 60, label: "1 min / s", detail: "60× simulated" },
  { value: 300, label: "5 min / s", detail: "300× simulated" },
  { value: 900, label: "15 min / s", detail: "900× simulated" },
];

const MODES: { id: WorkMode; icon: string; label: string; hint: string }[] = [
  {
    id: "home",
    icon: "🏠",
    label: "Smart Home",
    hint: "Inspect rooms, comfort and energy, and control heating or smart devices (Shortcut: 1)",
  },
  {
    id: "network",
    icon: "🛡",
    label: "Network & Security",
    hint: "View isolated network zones, firewall rules and live traffic flows (Shortcut: 2)",
  },
  {
    id: "lab",
    icon: "🧪",
    label: "Scenario Lab",
    hint: "Trigger physical faults and simulated cyber attacks against the twin (Shortcut: 3)",
  },
];

function weatherIcon(irradiance?: number): string {
  if (irradiance == null) return "🌡";
  if (irradiance >= 220) return "☀";
  if (irradiance > 25) return "⛅";
  return "☁";
}

function speedLabel(speed: number | undefined): string {
  if (speed === 0) return "Paused";
  const match = SPEED_OPTIONS.find((opt) => opt.value === speed);
  if (match) return match.label;
  return speed != null ? `${speed}×` : "–";
}

export function Header({
  house,
  snapshot,
  connected,
  mode,
  onMode,
  onTogglePause,
  onSelectSpeed,
  speedMenuOpen,
  onSpeedMenuOpenChange,
  onOpenHelp,
}: {
  house: House;
  snapshot: Snapshot | null;
  connected: boolean;
  mode: WorkMode;
  onMode: (m: WorkMode) => void;
  onTogglePause: () => void;
  onSelectSpeed: (speed: number) => void;
  speedMenuOpen: boolean;
  onSpeedMenuOpenChange: (open: boolean) => void;
  onOpenHelp: () => void;
}) {
  const speedWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!speedMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (speedWrapRef.current && !speedWrapRef.current.contains(e.target as Node)) {
        onSpeedMenuOpenChange(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, [speedMenuOpen, onSpeedMenuOpenChange]);

  const o = snapshot?.outdoor ?? {};
  const b = snapshot?.boiler;
  const outdoorTip = [
    o.temperature != null
      ? `Outdoor: ${o.temperature.toFixed(1)}°C · Humidity ${o.humidity ?? "–"}% · Sun ${o.irradiance ?? 0} W/m²`
      : null,
    b ? `Boiler: ${b.gas_kw.toFixed(1)} kW gas (${b.flow_temp.toFixed(0)}°C flow, ${b.gas_m3.toFixed(2)} m³)` : null,
    snapshot ? `Electricity: ${fmtPower(snapshot.totals.power_w)} (${snapshot.totals.electricity_kwh.toFixed(1)} kWh)` : null,
  ].filter(Boolean).join(" · ");

  const simSpeed = snapshot?.speed;
  const paused = simSpeed === 0;
  const simTimeText = snapshot?.ts
    ? `${fmtDay(snapshot.ts).replace(",", "")} ${fmtTime(snapshot.ts)}`
    : "–";

  return (
    <header className="header glass">
      <div className="brand" title={`${house.name}: ${house.description}`}>
        <span className="logo" aria-hidden="true">⌂</span>
        <div className="brand-text">
          <h1>Digital Twin Sentinel</h1>
          <span className="brand-sub">Smart home digital twin</span>
        </div>
      </div>

      <nav className="segmented mode-switcher" aria-label="Workspace mode" data-tour="mode-switcher">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            className={mode === m.id ? "active" : ""}
            aria-pressed={mode === m.id}
            onClick={() => onMode(m.id)}
            title={m.hint}
          >
            <span aria-hidden="true">{m.icon}</span> {m.label}
          </button>
        ))}
      </nav>

      <div className="header-right">
        <div
          className="header-chip clock-chip"
          title="Simulated house time (UTC) — adjust pace with the speed control"
        >
          <span className="muted">Sim time</span>
          <span className="muted" aria-hidden="true">·</span>
          <b>{simTimeText}</b>
        </div>

        <div
          className="header-chip weather-chip"
          title={outdoorTip || "Outdoor weather (temperature, humidity and sun)"}
          aria-label={outdoorTip || "Outdoor weather"}
        >
          <span className="weather-icon" aria-hidden="true">{weatherIcon(o.irradiance)}</span>
          <b>{o.temperature != null ? `${o.temperature.toFixed(1)}°C` : "–"}</b>
        </div>

        <div className="speed-control" ref={speedWrapRef} data-tour="speed-control">
          <button
            type="button"
            className={`speed-play-btn ${paused ? "paused" : ""}`}
            onClick={onTogglePause}
            aria-label={paused ? "Resume simulation" : "Pause simulation"}
            title={paused ? "Resume simulation (Space)" : "Pause simulation (Space)"}
          >
            {paused ? "▶" : "❚❚"}
          </button>

          <button
            type="button"
            className={`speed-menu-btn ${paused ? "paused" : ""}`}
            onClick={() => onSpeedMenuOpenChange(!speedMenuOpen)}
            aria-haspopup="listbox"
            aria-expanded={speedMenuOpen}
            aria-label={`Simulation speed: ${speedLabel(simSpeed)}`}
            title="Change how fast simulated time runs"
          >
            <span className="speed-caption">Speed</span>
            <b className="speed-value">{speedLabel(simSpeed)}</b>
            <span className="speed-chevron" aria-hidden="true">▾</span>
          </button>

          {speedMenuOpen && (
            <div className="hud-popover speed-popover glass" role="listbox" aria-label="Simulation speed">
              <div className="popover-head">Simulation speed</div>
              {SPEED_OPTIONS.map((opt) => {
                const active = simSpeed === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`popover-option ${active ? "active" : ""}`}
                    onClick={() => {
                      onSelectSpeed(opt.value);
                      onSpeedMenuOpenChange(false);
                    }}
                  >
                    <span>{opt.label}</span>
                    <span className="muted small">{opt.detail}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <LinkStatus snapshot={snapshot} connected={connected} />

        <button
          type="button"
          className="help-btn"
          onClick={onOpenHelp}
          aria-label="Help, guided tour and keyboard shortcuts"
          title="Welcome guide, tour & keyboard shortcuts (?)"
        >
          ?
        </button>
      </div>
    </header>
  );
}

function LinkStatus({ snapshot, connected }: { snapshot: Snapshot | null; connected: boolean }) {
  const link = snapshot?.link;
  let cls: "on" | "warn" | "off" = "on";
  let label = "Live";
  let suffix = "";
  let tooltip = "Connected to the house";

  if (!connected) {
    cls = "off";
    label = "Offline";
    tooltip = "Disconnected from the twin service — waiting to reconnect";
  } else if (link && !link.broker_connected) {
    cls = "off";
    label = "Offline";
    tooltip = "Disconnected from the MQTT broker — house updates paused";
  } else if (link && !link.house_online) {
    cls = "warn";
    label = "House offline";
    tooltip = "Connected to the broker, but the simulated house is not reporting";
  } else if (link?.transport === "mqtt") {
    if (link.secure) {
      label = "Live";
      suffix = "TLS";
      tooltip = `Connected to the house over an encrypted MQTT link (TLS 1.3) · ${link.msg_rate.toFixed(0)} msg/s`;
    } else {
      label = "Live";
      suffix = "MQTT";
      tooltip = `Connected to the house over MQTT · ${link.msg_rate.toFixed(0)} msg/s`;
    }
  } else if (link) {
    label = "Live";
    suffix = "Local";
    tooltip = "Connected to the house over the local in-process link (access rules enforced)";
  }

  return (
    <span className={`conn-badge ${cls}`} title={tooltip} role="status" aria-label={`${label}${suffix ? ` ${suffix}` : ""}: ${tooltip}`}>
      <span className="conn-dot" aria-hidden="true" />
      <span>{label}</span>
      {suffix && (
        <>
          <span className="conn-sep" aria-hidden="true">·</span>
          <span className={suffix === "TLS" ? "tls" : "muted"}>{suffix}</span>
        </>
      )}
    </span>
  );
}
