import { useState } from "react";
import { commandDevice } from "../api";
import { ACTION_LABEL, HIDDEN_FIELDS, ICONS, summary, ZONE_COLOR } from "../devices";
import { fmtPower, fmtTime } from "../format";
import type { DeviceSpec, House, Snapshot } from "../types";

function fieldValue(v: unknown): string {
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(1);
  if (v == null) return "–";
  return String(v);
}

export function DevicePanel({ spec, house, snapshot }: { spec: DeviceSpec; house: House; snapshot: Snapshot | null }) {
  const st = snapshot?.devices[spec.id];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actions = house.device_actions[spec.kind] ?? [];
  const zone = house.network.zones.find((z) => z.id === spec.zone);
  const roomName = spec.room ? house.rooms.find((r) => r.id === spec.room)?.name : "Outdoors";
  const kbps = snapshot?.network.device_kbps[spec.id];
  const events = (snapshot?.device_events ?? []).filter((e) => e.device === spec.id).slice(0, 8);
  const threats = (snapshot?.security?.active ?? []).filter((a) => a.device === spec.id);
  const account = house.security.acl[spec.id] ? spec.id
    : ["light", "smoke", "leak"].includes(spec.kind) ? "zigbee" : "router";
  const rules = house.security.acl[account] ?? [];
  const reach = Object.entries(house.network.matrix.cells[spec.zone] ?? {})
    .filter(([dst, c]) => c.allow && dst !== spec.zone && !(dst === "wan" && spec.zone === "iot" && !spec.cloud))
    .map(([dst, c]) => `${dst} (${c.services.join(", ")})`);

  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    try {
      await commandDevice(spec.id, action, extra);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card device-panel">
      <div className="card-head">
        <div>
          <h2>{ICONS[spec.kind] ?? "•"} {spec.name}</h2>
          <p className="muted">{roomName} · {spec.kind.replace("_", " ")}</p>
        </div>
        <span className="pill zone" style={{ borderColor: ZONE_COLOR[spec.zone], color: ZONE_COLOR[spec.zone] }}>
          {zone?.name ?? spec.zone} zone
        </span>
      </div>

      <div className="metrics">
        <div className="metric"><span className="label">Status</span><span className="value small-value">{summary(spec, st)}</span></div>
        <div className="metric"><span className="label">Power</span><span className="value">{st ? fmtPower(st.power_w) : "–"}</span></div>
        <div className="metric">
          <span className="label">Traffic</span>
          <span className="value">{kbps != null ? `${kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${kbps} kbit/s`}` : "0"}</span>
        </div>
      </div>

      {actions.length > 0 && (
        <div className="device-actions">
          {actions.filter((a) => a !== "set_schedule").map((a) => (
            <button key={a} disabled={busy || (a === "brew" && st?.phase !== "idle")} className={a === "brew" ? "primary" : ""}
              title={a === "brew" && st?.phase !== "idle" ? "There is already coffee in the pot" : undefined} onClick={() => run(a)}>
              {ACTION_LABEL[a] ?? a}
            </button>
          ))}
          {actions.includes("set_schedule") && (
            <label className="toggle">
              <input type="checkbox" checked={Boolean(st?.schedule_enabled)} disabled={busy}
                onChange={(e) => run("set_schedule", { enabled: e.target.checked })} />
              Brew every morning at {String(st?.schedule ?? "06:45")}
            </label>
          )}
          {error && <span className="error">{error}</span>}
        </div>
      )}

      <h3>Reported state</h3>
      <table className="kv">
        <tbody>
          {st && Object.entries(st).filter(([k]) => !HIDDEN_FIELDS.has(k)).map(([k, v]) => (
            <tr key={k}><td className="muted">{k.replace(/_/g, " ")}</td><td>{fieldValue(v)}</td></tr>
          ))}
          {st && <tr><td className="muted">last report</td><td>{fmtTime(st.ts)}</td></tr>}
        </tbody>
      </table>

      <h3>Network</h3>
      <p className="small">
        <b>{zone?.name}</b> {zone?.ssid ? <>· SSID “{zone.ssid}”</> : "· wired"} · VLAN {zone?.vlan} · {zone?.security}
      </p>
      <p className="small muted">
        Internet: {spec.zone === "cameras" ? "blocked (local only)" : spec.zone === "iot" ? (spec.cloud ? "vendor cloud only (HTTPS)" : "blocked: needs no cloud") : spec.id === "ai_server" ? "blocked (offline AI)" : "allowed"}
        {" · "}may reach: {reach.length ? reach.join("; ") : "nothing outside its zone"}
      </p>

      <h3>Security</h3>
      {threats.length > 0 && (
        <ul className="threats">
          {threats.map((a) => <li key={a.id} className={a.severity}><b>⚠ {a.title}</b><p>{a.detail}</p></li>)}
        </ul>
      )}
      <p className="small muted">
        {account === spec.id
          ? <>Own MQTT account over TLS: may publish {rules.filter((r) => r.access === "write").length} topics of its own and read only its own commands.</>
          : <>Reaches the broker through the <b>{account}</b> gateway account.</>}
        {house.security.signed_devices.includes(spec.id) && " Accepts only signed commands (HMAC + counter)."}
      </p>

      {events.length > 0 && (
        <>
          <h3>Recent events</h3>
          <ul className="events">
            {events.map((e, i) => (
              <li key={i}><span className="muted">{fmtTime(e.ts)}</span> {e.event.replace(/_/g, " ")}{e.by ? ` · by ${e.by}` : ""}{e.reason ? ` · ${e.reason}` : ""}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
