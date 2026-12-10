import { useState } from "react";
import { ICONS, ZONE_COLOR } from "../devices";
import { fmtTime } from "../format";
import type { House, Snapshot, ZoneId } from "../types";

const rate = (kbps: number) => (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${kbps.toFixed(1)} kbit/s`);

export function NetworkView({ house, snapshot, onSelectDevice }: {
  house: House;
  snapshot: Snapshot | null;
  onSelectDevice: (id: string) => void;
}) {
  const net = house.network;
  const live = snapshot?.network;
  const byId = Object.fromEntries(house.devices.map((d) => [d.id, d]));
  const zoneName = (z: string) => net.zones.find((x) => x.id === z)?.name ?? (z === "wan" ? "Internet" : z);
  const iso = net.iot_isolation;

  return (
    <div className="network">
      <IntrusionDetection house={house} snapshot={snapshot} onSelectDevice={onSelectDevice} />
      <section className="card">
        <div className="card-head">
          <div>
            <h2>Network zones</h2>
            <p className="muted small">Nothing that runs vendor firmware shares a network with the family's laptops and phones. Cameras never reach the internet.</p>
          </div>
          <div className="net-counters">
            <span className="pill ok">{live?.allowed ?? 0} allowed</span>
            <span className={`pill ${live?.denied ? "alert" : "ok"}`}>{live?.denied ?? 0} blocked</span>
            <span className={`pill ${live?.policy_mismatch ? "alert" : "ok"}`} title="Router decisions that differ from the policy the twin expects">
              {live?.policy_mismatch ?? 0} policy mismatches
            </span>
          </div>
        </div>
        <div className="zones">
          {net.zones.map((z) => {
            const ids = net.devices[z.id] ?? [];
            return (
              <div key={z.id} className="zone-card" style={{ borderTopColor: ZONE_COLOR[z.id] }}>
                <div className="zone-head">
                  <b style={{ color: ZONE_COLOR[z.id] }}>{z.name}</b>
                  <span className="muted small">VLAN {z.vlan}{z.ssid ? ` · “${z.ssid}”` : " · wired"}</span>
                </div>
                <p className="small">{z.purpose}</p>
                <p className="small muted">{z.security}</p>
                <div className="chips">
                  {ids.filter((id) => byId[id]?.kind !== "light").map((id) => (
                    <button key={id} className="chip" onClick={() => onSelectDevice(id)} title={byId[id]?.name}>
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
      </section>

      <div className="row">
        <section className="card">
          <div className="card-head"><h2>Firewall policy</h2><span className="muted small">default deny · row → column</span></div>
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
          <p className="muted small">Hover a cell for the reason. IoT → IoT is blocked by client isolation; nothing from the internet can open a connection in (remote access goes over a VPN).</p>
        </section>

        <section className="card">
          <div className="card-head"><h2>Live traffic</h2><span className="muted small">{live?.ts ? `last minute · ${fmtTime(live.ts)}` : ""}</span></div>
          <table className="kv">
            <tbody>
              {Object.entries(live?.pairs_kbps ?? {}).sort((a, b) => b[1] - a[1]).map(([pair, kbps]) => {
                const [s, d] = pair.split(">");
                return (
                  <tr key={pair}>
                    <td><span style={{ color: ZONE_COLOR[s as ZoneId] }}>{zoneName(s)}</span> → <span style={{ color: d === "wan" ? undefined : ZONE_COLOR[d as ZoneId] }}>{zoneName(d)}</span></td>
                    <td className="num">{rate(kbps)}</td>
                    <td className="num muted">{live?.pairs_total_mb[pair]?.toFixed(0)} MB total</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <h3>Blocked connections</h3>
          {(live?.blocked.length ?? 0) === 0
            ? <p className="muted small">None. Every connection matched the policy.</p>
            : (
              <ul className="events">
                {live!.blocked.map((b, i) => (
                  <li key={i}><span className="muted">{fmtTime(b.ts)}</span> {byId[b.src]?.name ?? b.src} → {byId[b.dst]?.name ?? b.dst}:{b.port} <span className="muted">· {b.reason}</span></li>
                ))}
              </ul>
            )}
        </section>
      </div>

      <section className="card">
        <div className="card-head"><h2>Security controls</h2><span className="muted small">what is in place, and what is still planned</span></div>
        <ul className="controls-list">
          {net.controls.map((c) => (
            <li key={c.id}>
              <span className={`pill ${c.status === "planned" ? "warning" : "ok"}`}>{c.status}</span>
              <b>{c.name}</b> <span className="muted">— {c.detail}</span>
            </li>
          ))}
        </ul>
        <AclExplorer house={house} />
      </section>
    </div>
  );
}

const RULE_LABEL: Record<string, string> = {
  scan: "port scan", blocked: "blocked attempts", camera_wan: "camera → internet", new_dest: "unexpected destination",
  volume: "upload volume", unknown: "unknown device", forged_command: "forged command",
};

function IntrusionDetection({ house, snapshot, onSelectDevice }: {
  house: House; snapshot: Snapshot | null; onSelectDevice: (id: string) => void;
}) {
  const sec = snapshot?.security;
  const byId = Object.fromEntries(house.devices.map((d) => [d.id, d]));
  const active = sec?.active ?? [];
  const link = snapshot?.link;
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Intrusion detection</h2>
          <p className="muted small">Every connection is checked against what the device is for (a MUD-style profile per device kind): scans, blocked attempts, unknown devices, unexpected destinations and upload volume. The lock and garage door report commands they refuse.</p>
        </div>
        <div className="ids-head">
          <span className={`pill ${active.length ? "alert" : "ok"}`}>{active.length ? `${active.length} active threat(s)` : "no threats"}</span>
          <span className="pill">{sec?.findings ?? 0} findings</span>
          <span className={`pill ${sec?.rejected_commands ? "alert" : "ok"}`}>{sec?.rejected_commands ?? 0} commands refused</span>
          <span className={`pill ${link?.secure ? "ok" : "warning"}`} title="Transport between the house and the twin">
            {link?.secure ? "🔒 TLS 1.3 + per-device logins" : link?.transport === "mqtt" ? "plain MQTT (dev broker)" : "in-process bus, ACL enforced"}
          </span>
        </div>
      </div>
      {active.length === 0
        ? <p className="muted small">All devices behave as their profiles say. Start an attack in the Scenario lab to see the twin react.</p>
        : (
          <ul className="threats">
            {active.map((a) => (
              <li key={a.id} className={a.severity} onClick={() => a.device && onSelectDevice(a.device)}>
                <b>{ICONS[byId[a.device ?? ""]?.kind] ?? "⚠"} {a.title}</b>{" "}
                <span className="muted small">· {byId[a.device ?? ""]?.name} · since {fmtTime(a.started_at)}</span>
                <p>{a.detail}</p>
              </li>
            ))}
          </ul>
        )}
      {(sec?.log.length ?? 0) > 0 && (
        <>
          <h3>Security log</h3>
          <ul className="events">
            {sec!.log.slice(0, 12).map((e, i) => (
              <li key={i}><span className="muted">{fmtTime(e.ts)}</span> <span className="pill small">{RULE_LABEL[e.rule] ?? e.rule}</span> {e.text}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function AclExplorer({ house }: { house: House }) {
  const accounts = Object.keys(house.security.acl);
  const [acc, setAcc] = useState("vacuum");
  const rules = house.security.acl[acc] ?? [];
  const byId = Object.fromEntries(house.devices.map((d) => [d.id, d]));
  return (
    <div>
      <h3>MQTT accounts and topic ACL <span className="muted small">· {house.security.accounts} accounts, one per Wi-Fi device plus gateways</span></h3>
      <div className="acl">
        <div>
          <select value={acc} onChange={(e) => setAcc(e.target.value)} size={8}>
            {accounts.map((a) => <option key={a} value={a}>{byId[a] ? `${ICONS[byId[a].kind] ?? ""} ${byId[a].name}` : a}</option>)}
          </select>
          <p className="muted small">Signed commands: {house.security.signed_devices.map((d) => byId[d]?.name ?? d).join(", ")}.</p>
        </div>
        <ul>
          {rules.map((r, i) => (
            <li key={i}><span className={r.access === "write" ? "w" : "r"}>{r.access === "write" ? "publish  " : "subscribe"}</span> {r.topic}</li>
          ))}
          <li className="muted">everything else: denied</li>
        </ul>
      </div>
    </div>
  );
}
