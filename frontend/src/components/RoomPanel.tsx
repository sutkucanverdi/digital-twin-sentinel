import { useEffect, useState } from "react";
import { getForecast, setHvac } from "../api";
import { fmtPower } from "../format";
import type { Forecast, HistoryPoint, HvacMode, RoomLive, RoomSpec } from "../types";
import { ResidualChart, TemperatureChart } from "./Charts";

const MODES: HvacMode[] = ["off", "heat"];
const WINDOW_HOURS = [3, 12, 24];
const ALERT_THRESHOLD_W = 350;

interface Draft {
  hvac_mode: HvacMode;
  setpoint: number;
}

export function RoomPanel({ spec, live, points }: { spec: RoomSpec; live?: RoomLive; points: HistoryPoint[] }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [whatif, setWhatif] = useState<Forecast | null>(null);
  const [hours, setHours] = useState(3);
  const [busy, setBusy] = useState(false);

  useEffect(() => setDraft(null), [spec.id]);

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

  if (!live) return <section className="card room-panel">Waiting for telemetry…</section>;

  const current: Draft = draft ?? { hvac_mode: live.hvac_mode, setpoint: live.setpoint };
  const since = (lastTs ?? 0) - hours * 3600;
  const visible = points.filter((p) => p.ts >= since);

  const apply = async () => {
    setBusy(true);
    try {
      await setHvac(spec.id, current.hvac_mode, current.setpoint);
      setDraft(null);
    } finally {
      setBusy(false);
    }
  };

  const shown = dirty ? whatif : forecast;
  const eta = shown?.time_to_setpoint_min[spec.id];
  const gasDelta = whatif && forecast ? whatif.gas_m3 - forecast.gas_m3 : null;

  return (
    <section className="card room-panel">
      <div className="card-head">
        <div>
          <h2>{spec.name}</h2>
          <p className="muted">
            {spec.area_m2} m² · {spec.window_m2 ? `${spec.window_m2} m² window (${spec.window_facing})` : "no window"} · {spec.radiator_w ? `radiator ${fmtPower(spec.radiator_w)} (ΔT50)` : "unheated"}
          </p>
        </div>
        <span className={`pill ${live.status}`}>{live.status === "ok" ? "Nominal" : live.status === "alert" ? "Critical" : "Anomaly"}</span>
      </div>

      <div className="metrics">
        <Metric label="Sensor" value={`${live.temperature.toFixed(1)}°C`} />
        <Metric label="Twin estimate" value={`${live.twin_temperature.toFixed(2)}°C`}
          hint={live.fidelity_rmse != null ? `model error ±${live.fidelity_rmse.toFixed(2)}°` : undefined} />
        <Metric label="Humidity" value={`${live.humidity.toFixed(0)}%`} />
        <Metric label="Radiator valve" value={`${live.valve.toFixed(0)}% open`}
          hint={live.heating ? `should give ${fmtPower(live.radiator_expected_w)}` : "closed"} />
        <Metric label="Heat delivered" value={live.heat_delivery_pct != null ? `${live.heat_delivery_pct}%` : "–"}
          hint={live.heat_delivery_pct != null ? "of what the radiator should give" : "radiator barely in use"}
          warn={live.heat_delivery_pct != null && live.heat_delivery_pct < 55} />
        <Metric label="Occupancy" value={live.occupancy ? "Occupied" : "Empty"} hint={`sub-meter ${fmtPower(live.power_w)}`} />
      </div>

      {spec.radiator_w === 0 ? (
        <p className="muted">No radiator here: the twin still models the room (the house around it, the open
          garage door, the EV charger) and flags heat it can't explain.</p>
      ) : <>
      <div className="controls">
        <div>
          <span className="label">Smart TRV</span>
          <div className="segmented">
            {MODES.map((m) => (
              <button key={m} className={current.hvac_mode === m ? "active" : ""}
                onClick={() => setDraft({ ...current, hvac_mode: m })}>
                {m === "off" ? "off (frost)" : m}
              </button>
            ))}
          </div>
        </div>
        <div className="setpoint">
          <span className="label">Setpoint <b>{current.setpoint.toFixed(1)}°C</b></span>
          <input type="range" min={15} max={28} step={0.5} value={current.setpoint}
            onChange={(e) => setDraft({ ...current, setpoint: Number(e.target.value) })} />
        </div>
        <div className="apply">
          <button className="primary" disabled={!dirty || busy} onClick={apply}>Apply</button>
          <button disabled={!dirty} onClick={() => setDraft(null)}>Reset</button>
        </div>
      </div>

      <div className={`whatif ${dirty ? "on" : ""}`}>
        {dirty ? <b>What-if preview · </b> : <b>Forecast · </b>}
        {current.hvac_mode === "off" ? "radiator off (frost protection at 7°C)"
          : eta != null ? (eta === 0 ? "at setpoint" : `reaches ${current.setpoint.toFixed(1)}°C in ~${eta} min`)
          : "won't reach the setpoint within 3 h"}
        {dirty && gasDelta != null && (
          <> · gas next 3 h: <b className={gasDelta > 0 ? "up" : "down"}>
            {gasDelta > 0 ? "+" : ""}{gasDelta.toFixed(2)} m³</b> vs current settings</>
        )}
        {dirty && <span className="muted"> (simulated by the twin, nothing sent yet)</span>}
      </div>
      </>}

      <div className="chart-head">
        <h3>Temperature</h3>
        <div className="segmented small">
          {WINDOW_HOURS.map((h) => (
            <button key={h} className={hours === h ? "active" : ""} onClick={() => setHours(h)}>{h}h</button>
          ))}
        </div>
      </div>
      <TemperatureChart points={visible} roomId={spec.id} forecast={forecast} whatif={dirty ? whatif : null} />

      <div className="chart-head">
        <h3>Unexplained heat flow <span className="muted">· {live.q_dist_w > 0 ? "+" : ""}{live.q_dist_w} W</span></h3>
        <span className="muted small">alert when beyond ±{ALERT_THRESHOLD_W} W for 10 min</span>
      </div>
      <ResidualChart points={visible} threshold={ALERT_THRESHOLD_W} />
    </section>
  );
}

function Metric({ label, value, hint, warn }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className={`metric ${warn ? "warn" : ""}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}
