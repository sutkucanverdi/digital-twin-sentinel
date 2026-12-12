import { useEffect, useState } from "react";
import { getForecast, setHvac } from "../api";
import { fmtPower, fmtSignedPower, fmtTimeAgo } from "../format";
import type { Alert, Forecast, HistoryPoint, HvacMode, RoomLive, RoomSpec } from "../types";
import { ResidualChart, TemperatureChart } from "./Charts";
import { CollapsibleSection, SummaryBanner, type SummaryTone, usePanelSections } from "./Collapsible";

const MODES: HvacMode[] = ["off", "heat"];
const WINDOW_HOURS = [3, 12, 24];
const ALERT_THRESHOLD_W = 350;

function humidityHint(rh: number): string {
  const rounded = Math.round(rh);
  if (rounded < 40) return "Dry";
  if (rounded > 60) return "Humid";
  return "Comfortable";
}

interface Draft {
  hvac_mode: HvacMode;
  setpoint: number;
}

function buildRoomSummary(
  spec: RoomSpec,
  live: RoomLive,
  roomAlerts: Alert[],
  now: number | null,
): { tone: SummaryTone; icon: string; text: string; subtext?: string } {
  const active = roomAlerts.find((a) => a.resolved_at == null);
  if (active) {
    const since = fmtTimeAgo(active.started_at, now);
    const tone: SummaryTone = active.severity === "critical" || live.status === "alert" ? "alert" : "warning";
    if (active.diagnosis === "window") {
      const mag = active.magnitude_w ?? Math.abs(live.q_dist_w);
      return {
        tone,
        icon: "🪟",
        text: `Window may be open — the twin sees ${fmtPower(Math.abs(mag))} of heat it cannot explain`,
        subtext: `Since ${since} · room is ${live.temperature.toFixed(1)} °C`,
      };
    }
    if (active.diagnosis === "radiator") {
      const pct = live.heat_delivery_pct != null ? `${live.heat_delivery_pct}%` : "less than expected";
      return {
        tone,
        icon: "♨",
        text: `Radiator underperforming — delivering ${pct} of expected heat`,
        subtext: `Since ${since} · air may be trapped in the radiator`,
      };
    }
    return {
      tone,
      icon: "⚠",
      text: `${active.title} — ${active.detail}`,
      subtext: `Since ${since}`,
    };
  }

  if (live.status !== "ok") {
    const tone: SummaryTone = live.status === "alert" ? "alert" : "warning";
    if (Math.abs(live.q_dist_w) >= ALERT_THRESHOLD_W) {
      const dir = live.q_dist_w < 0 ? "heat loss" : "extra heat";
      return {
        tone,
        icon: "⚠",
        text: `Unusual ${dir} — the twin sees ${fmtPower(Math.abs(live.q_dist_w))} it cannot explain`,
        subtext: `Sensor ${live.temperature.toFixed(1)} °C vs. twin ${live.twin_temperature.toFixed(1)} °C`,
      };
    }
    return {
      tone,
      icon: "⚠",
      text: `Thermal anomaly detected at ${live.temperature.toFixed(1)} °C`,
      subtext: live.heat_delivery_pct != null && live.heat_delivery_pct < 55
        ? `Radiator delivering only ${live.heat_delivery_pct}% of expected heat`
        : `Unexplained heat flow ${fmtSignedPower(live.q_dist_w)}`,
    };
  }

  const tempStr = `${live.temperature.toFixed(1)} °C`;
  if (spec.radiator_w === 0) {
    return {
      tone: "ok",
      icon: "✓",
      text: `All good — ${tempStr}, unheated room`,
    };
  }
  if (live.hvac_mode === "off") {
    return {
      tone: "ok",
      icon: "✓",
      text: `All good — ${tempStr}, radiator off (frost protection)`,
    };
  }
  if (live.heating) {
    return {
      tone: "ok",
      icon: "✓",
      text: `All good — ${tempStr}, heating to ${live.setpoint.toFixed(1)} °C`,
      subtext: `Radiator valve ${live.valve.toFixed(0)}% open`,
    };
  }
  return {
    tone: "ok",
    icon: "✓",
    text: `All good — ${tempStr}, holding ${live.setpoint.toFixed(1)} °C setpoint`,
  };
}

export function RoomPanel({
  spec,
  live,
  points,
  alerts = [],
  now = null,
}: {
  spec: RoomSpec;
  live?: RoomLive;
  points: HistoryPoint[];
  alerts?: Alert[];
  now?: number | null;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [whatif, setWhatif] = useState<Forecast | null>(null);
  const [hours, setHours] = useState(3);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [sections, toggleSection] = usePanelSections("room", {
    heating: true,
    twin: false,
    charts: true,
    forecast: true,
  });

  useEffect(() => {
    setDraft(null);
    setFeedback(null);
  }, [spec.id]);

  useEffect(() => {
    if (!feedback) return;
    const t = window.setTimeout(() => setFeedback(null), 3200);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const dirty = !!draft && !!live && (draft.hvac_mode !== live.hvac_mode || draft.setpoint !== live.setpoint);
  const lastTs = points[points.length - 1]?.ts;

  // Refresh the forecast as the twin advances, and immediately when the what-if changes.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      getForecast(spec.id, dirty ? draft! : undefined)
        .then((f) => {
          if (cancelled) return;
          setForecast(f.baseline);
          setWhatif(f.whatif);
        })
        .catch(() => {});
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // lastTs changes every simulated minute; round it so we refetch every ~5 simulated minutes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.id, dirty, draft?.hvac_mode, draft?.setpoint, lastTs ? Math.floor(lastTs / 300) : 0]);

  if (!live) {
    return (
      <section className="panel-stack">
        <SummaryBanner tone="offline" icon="…" text="Waiting for room telemetry…" />
      </section>
    );
  }

  const current: Draft = draft ?? { hvac_mode: live.hvac_mode, setpoint: live.setpoint };
  const since = (lastTs ?? 0) - hours * 3600;
  const visible = points.filter((p) => p.ts >= since);
  const roomAlerts = alerts.filter((a) => a.room === spec.id && !a.device);
  const banner = buildRoomSummary(spec, live, roomAlerts, now);

  const apply = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await setHvac(spec.id, current.hvac_mode, current.setpoint);
      setDraft(null);
      setFeedback(
        current.hvac_mode === "off"
          ? "Saved — radiator turned off (frost protection at 7 °C)"
          : `Saved — setpoint updated to ${current.setpoint.toFixed(1)} °C`,
      );
    } finally {
      setBusy(false);
    }
  };

  const shown = dirty ? whatif : forecast;
  const eta = shown?.time_to_setpoint_min[spec.id];
  const gasDelta = whatif && forecast ? whatif.gas_m3 - forecast.gas_m3 : null;
  const residualWarn = Math.abs(live.q_dist_w) >= ALERT_THRESHOLD_W;
  const deliveryWarn = live.heat_delivery_pct != null && live.heat_delivery_pct < 55;
  const occupied = live.occupancy && live.people > 0;
  const occupancyText = occupied ? `${live.people} ${live.people === 1 ? "person" : "people"}` : "Empty";
  const hasDeliveryPct = live.heat_delivery_pct != null && live.radiator_expected_w >= 5;

  return (
    <div className="panel-stack room-panel">
      <div className="panel-meta-row">
        <span className="panel-meta-left muted">
          {spec.floor === 0 ? "Ground floor" : "Upper floor"} · {spec.area_m2} m²
        </span>
        <span className={`pill occupancy-chip ${occupied ? "occupied" : ""}`}>
          {occupied ? `👤 ${occupancyText}` : "Empty"}
        </span>
      </div>

      <SummaryBanner tone={banner.tone} icon={banner.icon} text={banner.text} subtext={banner.subtext} />

      <div className="kpi-grid">
        <KpiTile
          label="Temperature"
          value={`${live.temperature.toFixed(1)} °C`}
          hint={
            spec.radiator_w > 0
              ? live.hvac_mode === "off"
                ? "Heating off"
                : `Target ${live.setpoint.toFixed(1)} °C`
              : "Unheated"
          }
        />
        <KpiTile
          label="Humidity"
          value={`${live.humidity.toFixed(0)} %`}
          hint={humidityHint(live.humidity)}
        />
        <KpiTile
          label="Power"
          value={fmtPower(live.power_w)}
          hint={spec.radiator_w > 0 ? (live.heating ? `Valve ${live.valve.toFixed(0)}%` : "Valve closed") : "Sub-meter"}
          warn={deliveryWarn}
        />
      </div>

      <CollapsibleSection
        title="Heating"
        open={sections.heating}
        onToggle={() => toggleSection("heating")}
        badge={
          spec.radiator_w === 0
            ? "Unheated"
            : deliveryWarn
              ? `${live.heat_delivery_pct}% delivery`
              : live.hvac_mode === "off"
                ? "Off"
                : `${live.setpoint.toFixed(1)} °C`
        }
        badgeTone={deliveryWarn ? "warning" : "neutral"}
      >
        {spec.radiator_w === 0 ? (
          <p className="panel-note">
            No radiator in this room. The thermal twin still models heat transfer from neighbouring rooms, the garage door, and the EV charger, and flags heat it cannot explain.
          </p>
        ) : (
          <div className="heating-block">
            <div className="controls">
              <div>
                <span className="label">Smart TRV mode</span>
                <div className="segmented">
                  {MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={current.hvac_mode === m ? "active" : ""}
                      onClick={() => setDraft({ ...current, hvac_mode: m })}
                    >
                      {m === "off" ? "Off (frost)" : "Heat"}
                    </button>
                  ))}
                </div>
              </div>
              <div className="setpoint">
                <span className="label">
                  Setpoint <b>{current.setpoint.toFixed(1)} °C</b>
                </span>
                <input
                  type="range"
                  min={15}
                  max={28}
                  step={0.5}
                  value={current.setpoint}
                  aria-label="Room temperature setpoint in degrees Celsius"
                  onChange={(e) => setDraft({ ...current, setpoint: Number(e.target.value) })}
                />
              </div>
            </div>

            <div className="action-bar">
              <button type="button" className="primary action-main" disabled={!dirty || busy} onClick={apply}>
                {busy ? "Applying…" : "Apply setpoint"}
              </button>
              <button type="button" disabled={!dirty || busy} onClick={() => setDraft(null)}>
                Reset
              </button>
            </div>

            {feedback && (
              <div className="action-feedback" role="status">
                ✓ {feedback}
              </div>
            )}

            <div className="sub-metrics">
              <div className="sub-metric">
                <span className="label">Radiator valve</span>
                <span className="sub-value">{live.valve.toFixed(0)}% open</span>
                <span className="hint">{live.heating ? `Expected ${fmtPower(live.radiator_expected_w)}` : "Closed"}</span>
              </div>
              <div className={`sub-metric ${deliveryWarn ? "warn" : ""}`}>
                <span className="label">Heat delivered</span>
                <span className="sub-value">{hasDeliveryPct ? `${live.heat_delivery_pct}%` : "0 W"}</span>
                <span className="hint">
                  {hasDeliveryPct
                    ? "Of expected radiator output"
                    : live.valve < 1
                      ? "Valve closed"
                      : "Radiator barely in use"}
                </span>
              </div>
            </div>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Twin vs. sensor"
        open={sections.twin}
        onToggle={() => toggleSection("twin")}
        badge={fmtSignedPower(live.q_dist_w)}
        badgeTone={residualWarn ? "warning" : "ok"}
      >
        <table className="kv">
          <tbody>
            <tr>
              <td className="muted">Sensor temperature</td>
              <td className="num">{live.temperature.toFixed(2)} °C</td>
            </tr>
            <tr>
              <td className="muted">Twin estimate</td>
              <td className="num">{live.twin_temperature.toFixed(2)} °C</td>
            </tr>
            <tr>
              <td className="muted">Model error (RMSE)</td>
              <td className="num">{live.fidelity_rmse != null ? `±${live.fidelity_rmse.toFixed(2)} °C` : "–"}</td>
            </tr>
            <tr>
              <td className="muted">Unexplained heat flow</td>
              <td className={`num ${residualWarn ? "text-warn" : ""}`}>{fmtSignedPower(live.q_dist_w)}</td>
            </tr>
            <tr>
              <td className="muted">Occupancy</td>
              <td className="num">{live.occupancy ? `Occupied (${live.people})` : "Empty"}</td>
            </tr>
            <tr>
              <td className="muted">Room geometry</td>
              <td className="num">
                {spec.area_m2} m² · {spec.window_m2 ? `${spec.window_m2} m² window (${spec.window_facing})` : "No window"}
              </td>
            </tr>
            <tr>
              <td className="muted">Radiator rating</td>
              <td className="num">{spec.radiator_w ? `${fmtPower(spec.radiator_w)} (ΔT50)` : "Unheated"}</td>
            </tr>
          </tbody>
        </table>
      </CollapsibleSection>

      <CollapsibleSection
        title="Charts"
        open={sections.charts}
        onToggle={() => toggleSection("charts")}
        badge={`Last ${hours} h`}
      >
        <div className="chart-head">
          <h4>Temperature, last {hours} h</h4>
          <div className="segmented small" role="group" aria-label="Chart history window">
            {WINDOW_HOURS.map((h) => (
              <button key={h} type="button" className={hours === h ? "active" : ""} onClick={() => setHours(h)}>
                {h} h
              </button>
            ))}
          </div>
        </div>
        <TemperatureChart points={visible} roomId={spec.id} forecast={forecast} whatif={dirty ? whatif : null} />

        <div className="chart-head">
          <h4>
            Unexplained heat flow, last {hours} h{" "}
            <span className={`muted ${residualWarn ? "text-warn" : ""}`}>· {fmtSignedPower(live.q_dist_w)}</span>
          </h4>
        </div>
        <p className="chart-caption">Alerts trigger if unexplained heat stays beyond ±{ALERT_THRESHOLD_W} W for 10 min.</p>
        <ResidualChart points={visible} threshold={ALERT_THRESHOLD_W} />
      </CollapsibleSection>

      {spec.radiator_w > 0 && (
        <CollapsibleSection
          title="Forecast"
          open={sections.forecast}
          onToggle={() => toggleSection("forecast")}
          badge={dirty ? "What-if" : "Next 3 h"}
          badgeTone={dirty ? "warning" : "neutral"}
        >
          <div className={`whatif ${dirty ? "on" : ""}`}>
            <p className="whatif-line">
              <b>{dirty ? "What-if preview: " : "3-hour forecast: "}</b>
              {current.hvac_mode === "off"
                ? "Radiator off (frost protection at 7 °C)."
                : eta != null
                  ? eta === 0
                    ? `Room is already at the ${current.setpoint.toFixed(1)} °C setpoint.`
                    : `Reaches ${current.setpoint.toFixed(1)} °C in about ${eta} min.`
                  : "Will not reach the setpoint within the next 3 h."}
            </p>
            {dirty && gasDelta != null && (
              <p className="whatif-line">
                Gas impact over next 3 h:{" "}
                <b className={gasDelta > 0 ? "up" : "down"}>
                  {gasDelta > 0 ? "+" : ""}{gasDelta.toFixed(2)} m³
                </b>{" "}
                compared with current settings.
              </p>
            )}
            {dirty && (
              <p className="muted small">Simulated by the thermal twin — click “Apply setpoint” in Heating to send it.</p>
            )}
          </div>
        </CollapsibleSection>
      )}
    </div>
  );
}

function KpiTile({ label, value, hint, warn }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className={`kpi-tile ${warn ? "warn" : ""}`}>
      <span className="label">{label}</span>
      <span className="kpi-value">{value}</span>
      {hint && <span className="kpi-hint">{hint}</span>}
    </div>
  );
}
