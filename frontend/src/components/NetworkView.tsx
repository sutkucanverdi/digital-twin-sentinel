import { useEffect, useState } from "react";
import { deviceKindLabel, ICONS, ZONE_COLOR } from "../devices";
import { fmtRate, fmtTimeAgo } from "../format";
import type { House, Snapshot, ZoneId } from "../types";
import { CollapsibleSection, SummaryBanner, usePanelSections } from "./Collapsible";

const RULE_LABEL: Record<string, string> = {
  scan: "port scan",
  blocked: "blocked attempts",
  camera_wan: "camera → internet",
  new_dest: "unexpected destination",
  volume: "upload volume",
  unknown: "unknown device",
  forged_command: "forged command",
};

export function NetworkView({ house, snapshot, onSelectDevice }: {
  house: House;
  snapshot: Snapshot | null;
  onSelectDevice: (id: string) => void;
}) {
  const [sections, toggleSection, setSectionOpen] = usePanelSections("network", {
    zones: true,
    ids: true,
    traffic: false,
    firewall: false,
    acl: false,
  });

  const net = house.network;
  const live = snapshot?.network;
  const sec = snapshot?.security;
  const link = snapshot?.link;
  const now = snapshot?.ts ?? null;
  const byId = Object.fromEntries(house.devices.map((d) => [d.id, d]));
  const zoneName = (z: string) => net.zones.find((x) => x.id === z)?.name ?? (z === "wan" ? "Internet" : z);
  const iso = net.iot_isolation;

  const activeThreats = sec?.active ?? [];
  const hasActiveThreats = activeThreats.length > 0;
  useEffect(() => {
    if (hasActiveThreats) setSectionOpen("ids", true);
  }, [hasActiveThreats, setSectionOpen]);
  const deniedTotal = live?.denied ?? 0;
  const allowedTotal = live?.allowed ?? 0;
  const refusedTotal = sec?.rejected_commands ?? 0;
  const mismatchTotal = live?.policy_mismatch ?? 0;

  const summaryLine = `${house.devices.length} devices · ${net.zones.length} zones · ${activeThreats.length} ${activeThreats.length === 1 ? "threat" : "threats"} · ${deniedTotal} connection${deniedTotal === 1 ? "" : "s"} blocked today`;
  const summaryTone = activeThreats.length > 0 || mismatchTotal > 0 ? "alert" : deniedTotal > 0 ? "warning" : "ok";
  const summaryText = activeThreats.length > 0
    ? `${activeThreats[0].title} — ${summaryLine}`
    : `All good — ${summaryLine}`;
  const transportText = link?.secure
    ? "🔒 TLS 1.3 + per-device logins"
    : link?.transport === "mqtt"
      ? "Plain MQTT (dev broker)"
      : "In-process bus, ACL enforced";

  return (
    <div className="panel-stack network">
      <SummaryBanner
        tone={summaryTone}
        icon={activeThreats.length > 0 ? "🛡" : "✓"}
        text={summaryText}
        subtext={`${transportText}${mismatchTotal > 0 ? ` · ${mismatchTotal} policy mismatches` : ""}`}
      />

      <div className="kpi-grid">
        <div className="kpi-tile">
          <span className="label">Allowed</span>
          <span className="kpi-value">{allowedTotal}</span>
          <span className="kpi-hint">Connections today</span>
        </div>
        <div className={`kpi-tile ${deniedTotal > 0 ? "warn" : ""}`}>
          <span className="label">Blocked</span>
          <span className="kpi-value">{deniedTotal}</span>
          <span className="kpi-hint">{mismatchTotal} mismatches</span>
        </div>
        <div className={`kpi-tile ${activeThreats.length > 0 || refusedTotal > 0 ? "warn" : ""}`}>
          <span className="label">Threats</span>
          <span className="kpi-value">{activeThreats.length}</span>
          <span className="kpi-hint">{refusedTotal} cmds refused</span>
        </div>
      </div>

      <CollapsibleSection
        title="Network zones"
        open={sections.zones}
        onToggle={() => toggleSection("zones")}
        badge={`${net.zones.length} zones`}
      >
        <p className="panel-note">
          Nothing that runs vendor firmware shares a network with the family's laptops and phones. Cameras never reach the internet.
        </p>
        <div className="zones">
          {net.zones.map((z) => {
            const ids = net.devices[z.id] ?? [];
            return (
              <div key={z.id} className="zone-card" style={{ borderTopColor: ZONE_COLOR[z.id] }}>
                <div className="zone-head">
                  <b style={{ color: ZONE_COLOR[z.id] }}>{z.name}</b>
                  <span className="muted small">VLAN {z.vlan}{z.ssid ? ` · “${z.ssid}”` : " · wired"}</span>
                </div>
                <p className="zone-purpose">{z.purpose}</p>
                <p className="small muted">{z.security}</p>
                <div className="chips">
                  {ids.filter((id) => byId[id]?.kind !== "light").map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="chip"
                      onClick={() => onSelectDevice(id)}
                      title={byId[id] ? `${byId[id].name} — ${deviceKindLabel(byId[id].kind)}` : id}
                    >
                      {ICONS[byId[id]?.kind] ?? "•"} {byId[id]?.name}
                    </button>
                  ))}
                  {ids.some((id) => byId[id]?.kind === "light") && (
                    <span className="chip">💡 {ids.filter((id) => byId[id]?.kind === "light").length} lights</span>
                  )}
                  {z.id === "guest" && <span className="muted small">visitors' phones</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="isolation">
          <b>How the IoT network is separated:</b>{" "}
          {Object.entries(iso.options).map(([mode, text]) => (
            <span key={mode} className={mode === iso.mode ? "chosen" : "alt"}>
              {mode === iso.mode ? "✔ " : "or "}<b>{mode === "guest_ssid" ? "guest Wi-Fi" : "second router"}</b>: {text}.{" "}
            </span>
          ))}
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title="Intrusion detection"
        open={sections.ids}
        onToggle={() => toggleSection("ids")}
        badge={activeThreats.length > 0 ? `${activeThreats.length} active` : `${sec?.findings ?? 0} findings`}
        badgeTone={activeThreats.length > 0 ? "alert" : "ok"}
      >
        <p className="panel-note">
          Every connection is checked against a MUD-style profile per device kind: scans, blocked attempts, unknown devices, unexpected destinations, and upload volume. The lock and garage door also report refused commands.
        </p>
        <div className="ids-head">
          <span className={`pill ${activeThreats.length ? "alert" : "ok"}`}>
            {activeThreats.length ? `${activeThreats.length} active ${activeThreats.length === 1 ? "threat" : "threats"}` : "No active threats"}
          </span>
          <span className="pill">{sec?.findings ?? 0} total findings</span>
          <span className={`pill ${refusedTotal ? "alert" : "ok"}`}>{refusedTotal} commands refused</span>
        </div>

        {activeThreats.length === 0 ? (
          <p className="panel-note">
            All devices behave within their expected profiles. Start an attack in the Scenario Lab to watch the twin react.
          </p>
        ) : (
          <ul className="threats">
            {activeThreats.map((a) => (
              <li key={a.id} className={a.severity} onClick={() => a.device && onSelectDevice(a.device)}>
                <b>{ICONS[byId[a.device ?? ""]?.kind] ?? "⚠"} {a.title}</b>{" "}
                <span className="muted small">
                  · {byId[a.device ?? ""]?.name ?? a.device} · since {fmtTimeAgo(a.started_at, now)}
                </span>
                <p>{a.detail}</p>
              </li>
            ))}
          </ul>
        )}

        {(sec?.log.length ?? 0) > 0 && (
          <div className="sub-section">
            <h4>Security log</h4>
            <ul className="events">
              {sec!.log.slice(0, 12).map((e, i) => (
                <li key={i}>
                  <span className="event-time">{fmtTimeAgo(e.ts, now)}</span>{" "}
                  <span className="pill small">{RULE_LABEL[e.rule] ?? e.rule}</span> {e.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Live traffic & blocked"
        open={sections.traffic}
        onToggle={() => toggleSection("traffic")}
        badge={live?.blocked.length ? `${live.blocked.length} blocked` : "Live"}
        badgeTone={live?.blocked.length ? "warning" : "neutral"}
      >
        <div className="sub-section-head">
          <h4>Zone traffic</h4>
          {live?.ts && <span className="muted small">Updated {fmtTimeAgo(live.ts, now)}</span>}
        </div>
        <table className="kv">
          <tbody>
            {Object.entries(live?.pairs_kbps ?? {}).sort((a, b) => b[1] - a[1]).map(([pair, kbps]) => {
              const [s, d] = pair.split(">");
              return (
                <tr key={pair}>
                  <td>
                    <span style={{ color: ZONE_COLOR[s as ZoneId] }}>{zoneName(s)}</span> →{" "}
                    <span style={{ color: d === "wan" ? undefined : ZONE_COLOR[d as ZoneId] }}>{zoneName(d)}</span>
                  </td>
                  <td className="num">{fmtRate(kbps)}</td>
                  <td className="num muted">{live?.pairs_total_mb[pair]?.toFixed(0) ?? 0} MB</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div className="sub-section">
          <h4>Blocked connections</h4>
          {(live?.blocked.length ?? 0) === 0 ? (
            <p className="panel-note">None. Every recent connection matched the firewall policy.</p>
          ) : (
            <ul className="events">
              {live!.blocked.map((b, i) => (
                <li key={i}>
                  <span className="event-time">{fmtTimeAgo(b.ts, now)}</span>{" "}
                  {byId[b.src]?.name ?? b.src} → {byId[b.dst]?.name ?? b.dst}:{b.port}{" "}
                  <span className="muted">· {b.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title="Firewall policy"
        open={sections.firewall}
        onToggle={() => toggleSection("firewall")}
        badge="Default deny"
      >
        <p className="panel-note">
          Rows show source zone, columns show destination zone. Hover a cell for the rule explanation.
        </p>
        <div className="table-scroll">
          <table className="matrix">
            <thead>
              <tr><th />{net.matrix.cols.map((c) => <th key={c}>{zoneName(c)}</th>)}</tr>
            </thead>
            <tbody>
              {net.matrix.rows.map((r) => (
                <tr key={r}>
                  <th style={{ color: ZONE_COLOR[r as ZoneId] }}>{zoneName(r)}</th>
                  {net.matrix.cols.map((c) => {
                    const cell = net.matrix.cells[r][c];
                    return (
                      <td key={c} className={cell.allow ? "allow" : "deny"} title={cell.note}>
                        {cell.allow ? cell.services.join(" ") || "✓" : "✕"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          IoT → IoT is blocked by client isolation; nothing from the internet can open a connection in (remote access goes over a VPN).
        </p>
      </CollapsibleSection>

      <CollapsibleSection
        title="Security controls & MQTT ACL"
        open={sections.acl}
        onToggle={() => toggleSection("acl")}
        badge={`${house.security.accounts} accounts`}
      >
        <ul className="controls-list">
          {net.controls.map((c) => (
            <li key={c.id}>
              <span className={`pill ${c.status === "planned" ? "warning" : "ok"}`}>{c.status}</span>
              <b>{c.name}</b> <span className="muted">— {c.detail}</span>
            </li>
          ))}
        </ul>
        <AclExplorer house={house} />
      </CollapsibleSection>
    </div>
  );
}

function AclExplorer({ house }: { house: House }) {
  const accounts = Object.keys(house.security.acl);
  const [acc, setAcc] = useState("vacuum");
  const rules = house.security.acl[acc] ?? [];
  const byId = Object.fromEntries(house.devices.map((d) => [d.id, d]));
  return (
    <div className="sub-section">
      <h4>
        MQTT accounts &amp; topic ACL{" "}
        <span className="muted small">· {house.security.accounts} accounts, one per Wi-Fi device plus gateways</span>
      </h4>
      <div className="acl">
        <div>
          <select value={acc} onChange={(e) => setAcc(e.target.value)} size={7} aria-label="MQTT account">
            {accounts.map((a) => (
              <option key={a} value={a}>
                {byId[a] ? `${ICONS[byId[a].kind] ?? ""} ${byId[a].name}` : a}
              </option>
            ))}
          </select>
          <p className="muted small">
            Signed commands: {house.security.signed_devices.map((d) => byId[d]?.name ?? d).join(", ")}.
          </p>
        </div>
        <ul>
          {rules.map((r, i) => (
            <li key={i}>
              <span className={r.access === "write" ? "w" : "r"}>
                {r.access === "write" ? "publish  " : "subscribe"}
              </span>{" "}
              {r.topic}
            </li>
          ))}
          <li className="muted">everything else: denied</li>
        </ul>
      </div>
    </div>
  );
}
