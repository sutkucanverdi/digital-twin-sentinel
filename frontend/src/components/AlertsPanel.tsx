import { useEffect, useRef } from "react";
import { ICONS } from "../devices";
import { fmtDuration, fmtPower, fmtTime } from "../format";
import type { Alert, House, Selection } from "../types";

function isThreat(a: Alert): boolean {
  return a.kind.startsWith("ids_") || a.kind === "forged_command";
}

function alertIcon(a: Alert, house: House): string {
  if (isThreat(a)) return "🛡 ";
  if (a.diagnosis === "window") return "🪟 ";
  if (a.diagnosis === "radiator") return "♨ ";
  if (a.device) return `${ICONS[house.devices.find((d) => d.id === a.device)?.kind ?? ""] ?? "•"} `;
  return "";
}

export function AlertsPanel({
  alerts,
  threats = [],
  house,
  now,
  open,
  onOpenChange,
  onSelect,
}: {
  alerts: Alert[];
  threats?: Alert[];
  house: House;
  now: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (s: Selection) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [open, onOpenChange]);

  const names: Record<string, string> = {
    outdoor: "Outdoors",
    network: "Network",
    ...Object.fromEntries(house.rooms.map((r) => [r.id, r.name])),
  };

  // Deduplicate alerts and security threats by id.
  const byId = new Map<number, Alert>();
  for (const a of alerts) byId.set(a.id, a);
  for (const t of threats) byId.set(t.id, t);
  const combined = [...byId.values()];

  const activeAll = combined.filter((a) => a.resolved_at == null);
  const threatIds = new Set(threats.map((t) => t.id));
  const activeThreats = activeAll.filter((a) => threatIds.has(a.id) || isThreat(a));
  const activeOther = activeAll.filter((a) => !threatIds.has(a.id) && !isThreat(a));
  const resolved = combined.filter((a) => a.resolved_at != null).slice(0, 4);

  const totalActive = activeAll.length;
  const hasCritical = activeThreats.length > 0 || activeAll.some((a) => a.severity === "critical");
  const badgeTone = totalActive === 0 ? "ok" : hasCritical ? "critical" : "warning";

  const badgeText = (() => {
    if (totalActive === 0) return "✓ All systems normal · 0 threats";
    const parts: string[] = [];
    if (activeOther.length > 0) parts.push(`${activeOther.length} ${activeOther.length === 1 ? "alert" : "alerts"}`);
    if (activeThreats.length > 0) parts.push(`${activeThreats.length} ${activeThreats.length === 1 ? "threat" : "threats"}`);
    else parts.push("0 threats");
    return parts.join(" · ");
  })();

  const pickTarget = (a: Alert): Selection => {
    if (a.device) {
      const known = house.devices.some((d) => d.id === a.device);
      return { type: "device", id: known ? a.device : "router" };
    }
    return { type: "room", id: a.room };
  };

  return (
    <div className="status-widget" ref={wrapRef}>
      {open && (
        <section className="status-popover glass" aria-label="Twin alerts list">
          <div className="status-popover-head">
            <b>System alerts</b>
            <span className="muted small">
              {totalActive > 0 ? `${totalActive} active` : "All clear"}
            </span>
          </div>
          {activeAll.length === 0 && resolved.length === 0 ? (
            <p className="muted small status-empty">
              No anomalies or threats detected. Try starting a fault or attack in Scenario Lab.
            </p>
          ) : (
            <ul className="status-list">
              {[...activeAll, ...resolved].map((a) => (
                <li
                  key={a.id}
                  className={`alert ${a.resolved_at != null ? "resolved" : a.severity}`}
                  onClick={() => onSelect(pickTarget(a))}
                >
                  <div className="alert-top">
                    <b>{alertIcon(a, house)}{a.title}</b>
                    <span className="muted">
                      {names[a.room] ?? a.room} · {fmtTime(a.started_at)}
                    </span>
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
          )}
        </section>
      )}

      <button
        type="button"
        className={`status-badge glass ${badgeTone} ${totalActive > 0 ? "pulsing" : ""}`}
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-label={`System status: ${badgeText}. Click to ${open ? "hide" : "show"} alert details.`}
        title="Click to show or hide active alerts and security threats"
        data-tour="status-badge"
      >
        {totalActive > 0 && <span className="status-dot" aria-hidden="true" />}
        <span>{badgeText}</span>
        <span className="status-chevron" aria-hidden="true">{open ? "▾" : "▴"}</span>
      </button>
    </div>
  );
}
