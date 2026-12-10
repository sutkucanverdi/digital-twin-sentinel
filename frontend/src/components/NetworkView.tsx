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
        <div className="card-head"><h2>Security controls</h2><span className="muted small">what this twin models today, and what phase 2 adds</span></div>
        <ul className="controls-list">
          {net.controls.map((c) => (
            <li key={c.id}>
              <span className={`pill ${c.status === "planned" ? "warning" : "ok"}`}>{c.status}</span>
              <b>{c.name}</b> <span className="muted">— {c.detail}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
