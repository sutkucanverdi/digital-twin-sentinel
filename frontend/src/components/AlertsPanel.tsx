import { fmtDuration, fmtPower, fmtTime } from "../format";
import { ICONS } from "../devices";
import type { Alert, House, Selection } from "../types";

function icon(a: Alert, house: House) {
  if (a.diagnosis === "window") return "🪟 ";
  if (a.diagnosis === "radiator") return "♨ ";
  if (a.device) return `${ICONS[house.devices.find((d) => d.id === a.device)?.kind ?? ""] ?? "•"} `;
  return "";
}

export function AlertsPanel({ alerts, house, now, onSelect, compact = false }: {
  alerts: Alert[];
  house: House;
  now: number | null;
  onSelect: (s: Selection) => void;
  compact?: boolean;
}) {
  const names: Record<string, string> = { outdoor: "Outdoors", ...Object.fromEntries(house.rooms.map((r) => [r.id, r.name])) };
  const active = alerts.filter((a) => a.resolved_at == null);
  const resolved = alerts.filter((a) => a.resolved_at != null).slice(0, compact ? 2 : 8);
  return (
    <section className={`card alerts ${compact ? "compact" : ""}`}>
      <div className="card-head">
        <h2>Twin alerts</h2>
        <span className={`pill ${active.length ? "warning" : "ok"}`}>{active.length ? `${active.length} active` : "All clear"}</span>
      </div>
      {alerts.length === 0 && <p className="muted">No anomalies detected yet. Try injecting a fault in the Scenario Lab.</p>}
      <ul>
        {[...active, ...resolved].map((a) => (
          <li key={a.id} className={`alert ${a.resolved_at != null ? "resolved" : a.severity}`} onClick={() => onSelect(a.device ? { type: "device", id: a.device } : { type: "room", id: a.room })}>
            <div className="alert-top">
              <b>{icon(a, house)}{a.title}</b>
              <span className="muted">{names[a.room]} · {fmtTime(a.started_at)}</span>
            </div>
            <p>{a.detail}</p>
            <span className="muted small">
              {a.magnitude_w != null && <>~{fmtPower(a.magnitude_w)} unexplained · </>}
              {a.resolved_at != null
                ? `resolved after ${fmtDuration(a.resolved_at - a.started_at)}`
                : now ? `active for ${fmtDuration(now - a.started_at)}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
