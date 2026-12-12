import { useEffect, useState } from "react";
import { commandDevice } from "../api";
import {
  ACTION_LABEL,
  deviceKindLabel,
  devicePinState,
  HIDDEN_FIELDS,
  shortState,
  summary,
  ZONE_COLOR,
} from "../devices";
import { fmtPower, fmtRate, fmtTimeAgo } from "../format";
import type { Alert, DeviceSpec, DeviceState, House, Snapshot } from "../types";
import { CollapsibleSection, SummaryBanner, type SummaryTone, usePanelSections } from "./Collapsible";
import { DeviceIcon } from "./DeviceIcon";

const PRIMARY_ACTIONS = new Set(["brew", "lock", "unlock", "open", "close", "start", "on"]);

function formatFieldLabel(key: string): string {
  const map: Record<string, string> = {
    water_pct: "Water level",
    beans_pct: "Coffee beans",
    soc_pct: "Battery charge",
    battery_pct: "Battery",
    co_ppm: "CO level",
    used_gb: "Storage used",
    car_home: "Car parked",
    schedule_enabled: "Morning schedule",
    schedule: "Scheduled time",
    privacy: "Privacy shutter",
    recording: "Recording motion",
    locked: "Door locked",
    open: "Door open",
    charging: "Charging",
    paused: "Paused",
    online: "Online",
    phase: "Phase",
    task: "Current task",
    mode: "Mode",
    running: "Running",
    alarm: "Alarm",
    wet: "Moisture sensor",
    home: "At home",
    on: "Power state",
  };
  return map[key] ?? key.replace(/_/g, " ");
}

function formatFieldValue(key: string, v: unknown): string {
  if (v == null) return "–";
  if (typeof v === "boolean") {
    if (key === "wet") return v ? "Wet (leak)" : "Dry";
    if (key === "on") return v ? "On" : "Off";
    return v ? "Yes" : "No";
  }
  if (typeof v === "number") {
    if (key.endsWith("_pct")) return `${Math.round(v)} %`;
    if (key.endsWith("_ppm")) return `${v} ppm`;
    if (key.endsWith("_gb")) return `${Math.round(v)} GB`;
    if (key.endsWith("_w")) return fmtPower(v);
    if (key.includes("temp")) return `${v.toFixed(1)} °C`;
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }
  const s = String(v).replace(/_/g, " ");
  return s ? s[0].toUpperCase() + s.slice(1) : "–";
}

function buildDeviceSummary(
  spec: DeviceSpec,
  st: DeviceState | undefined,
  threats: Alert[],
  alerts: Alert[],
  blockedCount: number,
  now: number | null,
): { tone: SummaryTone; icon: string; text: string; subtext?: string } {
  if (threats.length > 0) {
    const t = threats[0];
    const extra = blockedCount > 0
      ? `the firewall blocked ${blockedCount} connection${blockedCount === 1 ? "" : "s"}`
      : t.detail;
    return {
      tone: "alert",
      icon: "🛡",
      text: `${t.title} — ${extra}`,
      subtext: `Since ${fmtTimeAgo(t.started_at, now)}`,
    };
  }
  if (alerts.length > 0) {
    const a = alerts[0];
    return {
      tone: a.severity === "critical" ? "alert" : "warning",
      icon: "⚠",
      text: `${a.title} — ${a.detail}`,
      subtext: `Since ${fmtTimeAgo(a.started_at, now)}`,
    };
  }
  if (!st) {
    return { tone: "offline", icon: "…", text: "Waiting for telemetry from this device…" };
  }
  if (st.online === false) {
    return {
      tone: "offline",
      icon: "○",
      text: "Device offline",
      subtext: `Last report ${fmtTimeAgo(st.ts, now)}`,
    };
  }
  const health = devicePinState(spec, st);
  const stateLine = summary(spec, st);
  if (health === "warning") {
    return {
      tone: "warning",
      icon: "⚠",
      text: `${stateLine} — needs attention`,
    };
  }
  if (health === "active") {
    return {
      tone: "active",
      icon: "●",
      text: `${stateLine}${st.power_w >= 10 ? ` · drawing ${fmtPower(st.power_w)}` : ""}`,
    };
  }
  return {
    tone: "ok",
    icon: "✓",
    text: `All good — ${stateLine}`,
  };
}

export function DevicePanel({ spec, house, snapshot }: { spec: DeviceSpec; house: House; snapshot: Snapshot | null }) {
  const st = snapshot?.devices[spec.id];
  const now = snapshot?.ts ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [sections, toggleSection, setSectionOpen] = usePanelSections("device", {
    controls: true,
    state: true,
    network: false,
  });

  useEffect(() => {
    setError(null);
    setFeedback(null);
  }, [spec.id]);

  useEffect(() => {
    if (!feedback) return;
    const t = window.setTimeout(() => setFeedback(null), 3000);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const actions = house.device_actions[spec.kind] ?? [];
  const zone = house.network.zones.find((z) => z.id === spec.zone);
  const roomName = spec.room ? house.rooms.find((r) => r.id === spec.room)?.name ?? spec.room : "Outdoors";
  const kbps = snapshot?.network.device_kbps[spec.id];
  const events = (snapshot?.device_events ?? []).filter((e) => e.device === spec.id).slice(0, 8);
  const threats = (snapshot?.security?.active ?? []).filter((a) => a.device === spec.id && a.resolved_at == null);
  const hasThreats = threats.length > 0;
  useEffect(() => {
    if (hasThreats) setSectionOpen("network", true);
  }, [hasThreats, setSectionOpen]);
  const devAlerts = (snapshot?.alerts ?? []).filter((a) => a.device === spec.id && a.resolved_at == null);
  const blockedCount = (snapshot?.network.blocked ?? []).filter((b) => b.src === spec.id || b.dst === spec.id).length;

  const account = house.security.acl[spec.id]
    ? spec.id
    : ["light", "smoke", "leak"].includes(spec.kind)
      ? "zigbee"
      : "router";
  const rules = house.security.acl[account] ?? [];
  const reach = Object.entries(house.network.matrix.cells[spec.zone] ?? {})
    .filter(([dst, c]) => c.allow && dst !== spec.zone && !(dst === "wan" && spec.zone === "iot" && !spec.cloud))
    .map(([dst, c]) => `${dst} (${c.services.join(", ")})`);

  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await commandDevice(spec.id, action, extra);
      const label = action === "set_schedule"
        ? (extra.enabled ? "Morning schedule enabled" : "Morning schedule disabled")
        : (ACTION_LABEL[action] ?? action);
      setFeedback(`Done — ${label}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const banner = buildDeviceSummary(spec, st, threats, devAlerts, blockedCount, now);
  const buttonActions = actions.filter((a) => a !== "set_schedule");

  return (
    <div className="panel-stack device-panel">
      <div className="panel-meta-row">
        <span className="panel-meta-left">
          <span className="panel-device-icon" style={{ borderColor: ZONE_COLOR[spec.zone] }}>
            <DeviceIcon kind={spec.kind} size={15} />
          </span>
          <span className="muted">{roomName} · {deviceKindLabel(spec.kind)}</span>
        </span>
        <span className="pill zone" style={{ borderColor: ZONE_COLOR[spec.zone], color: ZONE_COLOR[spec.zone] }}>
          {zone?.name ?? spec.zone} zone
        </span>
      </div>

      <SummaryBanner tone={banner.tone} icon={banner.icon} text={banner.text} subtext={banner.subtext} />

      <div className="kpi-grid">
        <div className="kpi-tile">
          <span className="label">State</span>
          <span className="kpi-value kpi-value-text">{shortState(spec, st)}</span>
          <span className="kpi-hint">{st?.online === false ? "Unreachable" : "Live"}</span>
        </div>
        <div className="kpi-tile">
          <span className="label">Power</span>
          <span className="kpi-value">{st ? fmtPower(st.power_w) : "–"}</span>
          <span className="kpi-hint">Current draw</span>
        </div>
        <div className="kpi-tile">
          <span className="label">Traffic</span>
          <span className="kpi-value">{fmtRate(kbps)}</span>
          <span className="kpi-hint">Last minute</span>
        </div>
      </div>

      {actions.length > 0 && (
        <CollapsibleSection
          title="Controls"
          open={sections.controls}
          onToggle={() => toggleSection("controls")}
          badge={`${actions.length} ${actions.length === 1 ? "action" : "actions"}`}
        >
          <div className="device-actions">
            {buttonActions.map((a) => {
              const disabled = busy || (a === "brew" && st?.phase !== "idle");
              const isPrimary = PRIMARY_ACTIONS.has(a);
              return (
                <button
                  key={a}
                  type="button"
                  disabled={disabled}
                  className={isPrimary ? "primary action-main" : "action-secondary"}
                  title={a === "brew" && st?.phase !== "idle" ? "There is already coffee in the pot" : undefined}
                  onClick={() => run(a)}
                >
                  {ACTION_LABEL[a] ?? a}
                </button>
              );
            })}
          </div>
          {actions.includes("set_schedule") && (
            <label className="toggle schedule-toggle">
              <input
                type="checkbox"
                checked={Boolean(st?.schedule_enabled)}
                disabled={busy}
                onChange={(e) => run("set_schedule", { enabled: e.target.checked })}
              />
              <span>Brew every morning at {String(st?.schedule ?? "06:45")}</span>
            </label>
          )}
          {feedback && (
            <div className="action-feedback" role="status">
              ✓ {feedback}
            </div>
          )}
          {error && <p className="error">{error}</p>}
        </CollapsibleSection>
      )}

      <CollapsibleSection
        title="Live state"
        open={sections.state}
        onToggle={() => toggleSection("state")}
        badge={events.length > 0 ? `${events.length} events` : undefined}
      >
        <table className="kv">
          <tbody>
            {st && Object.entries(st).filter(([k]) => !HIDDEN_FIELDS.has(k)).map(([k, v]) => (
              <tr key={k}>
                <td className="muted">{formatFieldLabel(k)}</td>
                <td className="num">{formatFieldValue(k, v)}</td>
              </tr>
            ))}
            {st && (
              <tr>
                <td className="muted">Last report</td>
                <td className="num">{fmtTimeAgo(st.ts, now)}</td>
              </tr>
            )}
          </tbody>
        </table>

        {events.length > 0 && (
          <div className="sub-section">
            <h4>Recent events</h4>
            <ul className="events">
              {events.map((e, i) => (
                <li key={i}>
                  <span className="event-time">{fmtTimeAgo(e.ts, now)}</span>{" "}
                  <span>{e.event.replace(/_/g, " ")}</span>
                  {e.by ? <span className="muted"> · by {e.by}</span> : null}
                  {e.reason ? <span className="muted"> · {e.reason}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Network & security"
        open={sections.network}
        onToggle={() => toggleSection("network")}
        badge={threats.length > 0 ? `${threats.length} ${threats.length === 1 ? "threat" : "threats"}` : zone?.name ?? spec.zone}
        badgeTone={threats.length > 0 ? "alert" : "ok"}
      >
        {threats.length > 0 && (
          <ul className="threats">
            {threats.map((a) => (
              <li key={a.id} className={a.severity}>
                <b>⚠ {a.title}</b>{" "}
                <span className="muted small">· since {fmtTimeAgo(a.started_at, now)}</span>
                <p>{a.detail}</p>
              </li>
            ))}
          </ul>
        )}

        <table className="kv">
          <tbody>
            <tr>
              <td className="muted">Network zone</td>
              <td className="num">
                <b style={{ color: ZONE_COLOR[spec.zone] }}>{zone?.name ?? spec.zone}</b> · VLAN {zone?.vlan}
              </td>
            </tr>
            <tr>
              <td className="muted">Connection</td>
              <td className="num">{zone?.ssid ? `Wi-Fi “${zone.ssid}”` : "Wired Ethernet"}</td>
            </tr>
            <tr>
              <td className="muted">Link security</td>
              <td className="num">{zone?.security ?? "–"}</td>
            </tr>
            <tr>
              <td className="muted">Internet access</td>
              <td className="num">
                {spec.zone === "cameras"
                  ? "Blocked (local only)"
                  : spec.zone === "iot"
                    ? spec.cloud ? "Vendor cloud only (HTTPS)" : "Blocked (no cloud needed)"
                    : spec.id === "ai_server"
                      ? "Blocked (offline AI)"
                      : "Allowed"}
              </td>
            </tr>
            <tr>
              <td className="muted">May reach</td>
              <td className="num">{reach.length ? reach.join("; ") : "Own zone only"}</td>
            </tr>
          </tbody>
        </table>

        <p className="panel-note">
          {account === spec.id ? (
            <>Own MQTT account over TLS: may publish {rules.filter((r) => r.access === "write").length} topics of its own and subscribe only to its own commands.</>
          ) : (
            <>Reaches the broker through the <b>{account}</b> gateway account.</>
          )}
          {house.security.signed_devices.includes(spec.id) && " Accepts only signed commands (HMAC + counter)."}
        </p>
      </CollapsibleSection>
    </div>
  );
}
