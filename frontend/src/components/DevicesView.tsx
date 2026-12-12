import { useMemo, useState } from "react";
import {
  deviceKindLabel,
  devicePinState,
  isActive,
  PIN_STATE_COLOR,
  type PinHealthState,
  summary,
  ZONE_COLOR,
} from "../devices";
import { fmtPower, fmtTimeAgo } from "../format";
import type { House, Snapshot } from "../types";
import { CollapsibleSection, SummaryBanner, usePanelSections } from "./Collapsible";
import { DeviceIcon } from "./DeviceIcon";

type StatusFilter = "all" | "active" | "alert" | "idle" | "offline";

const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "alert", label: "Alerts" },
  { id: "idle", label: "Idle" },
  { id: "offline", label: "Offline" },
];

/** Every device in the house, searchable and filterable by room and status. */
export function DevicesView({ house, snapshot, selected, onSelect }: {
  house: House;
  snapshot: Snapshot | null;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [roomFilter, setRoomFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sections, toggleSection] = usePanelSections("devices", {
    list: true,
    events: false,
  });

  const now = snapshot?.ts ?? null;
  const events = snapshot?.device_events ?? [];
  const totalPower = Object.values(snapshot?.devices ?? {}).reduce((a, s) => a + s.power_w, 0);

  const groups = useMemo<{ id: string; name: string }[]>(() => [
    ...house.rooms.map((r) => ({ id: r.id, name: r.name })),
    { id: "", name: "Outdoors & people" },
  ], [house.rooms]);

  const roomNameById = useMemo(
    () => Object.fromEntries(groups.map((g) => [g.id, g.name])),
    [groups],
  );

  // Build per-device health & headline map from live snapshot.
  const deviceMeta = useMemo(() => {
    const threatByDev = new Map<string, string>();
    for (const t of snapshot?.security?.active ?? []) {
      if (t.resolved_at == null && t.device && !threatByDev.has(t.device)) {
        threatByDev.set(t.device, t.title);
      }
    }
    const alertByDev = new Map<string, { severity: "warning" | "critical"; title: string }>();
    for (const a of snapshot?.alerts ?? []) {
      if (a.resolved_at == null && a.device) {
        const prev = alertByDev.get(a.device);
        if (!prev || a.severity === "critical") {
          alertByDev.set(a.device, { severity: a.severity, title: a.title });
        }
      }
    }
    const map = new Map<string, { health: PinHealthState; stateLine: string; active: boolean; offline: boolean }>();
    for (const d of house.devices) {
      const st = snapshot?.devices[d.id];
      const threatTitle = threatByDev.get(d.id);
      const alertInfo = alertByDev.get(d.id);
      const health = devicePinState(d, st, {
        threat: Boolean(threatTitle),
        alertSeverity: alertInfo?.severity ?? null,
      });
      const stateLine = threatTitle ?? alertInfo?.title ?? summary(d, st);
      map.set(d.id, {
        health,
        stateLine,
        active: isActive(d, st),
        offline: st?.online === false,
      });
    }
    return map;
  }, [house.devices, snapshot]);

  let alertCount = 0;
  let activeCount = 0;
  let offlineCount = 0;
  for (const m of deviceMeta.values()) {
    if (m.health === "attack" || m.health === "alert" || m.health === "warning") alertCount++;
    if (m.active) activeCount++;
    if (m.offline) offlineCount++;
  }

  const q = query.trim().toLowerCase();
  const matchesFilter = (d: House["devices"][number]) => {
    const meta = deviceMeta.get(d.id);
    if (roomFilter !== "all" && (d.room ?? "") !== roomFilter) return false;
    if (statusFilter === "active" && !meta?.active) return false;
    if (statusFilter === "alert" && meta?.health !== "attack" && meta?.health !== "alert" && meta?.health !== "warning") return false;
    if (statusFilter === "idle" && (meta?.active || meta?.offline)) return false;
    if (statusFilter === "offline" && !meta?.offline) return false;
    if (q) {
      const rName = (roomNameById[d.room ?? ""] ?? "").toLowerCase();
      const hay = `${d.name} ${deviceKindLabel(d.kind)} ${d.kind.replace(/_/g, " ")} ${rName} ${meta?.stateLine ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const filteredDevices = house.devices.filter(matchesFilter);
  const isFiltered = q.length > 0 || roomFilter !== "all" || statusFilter !== "all";

  const summaryTone = alertCount > 0 ? "alert" : offlineCount > 0 ? "warning" : "ok";
  const summaryText = alertCount > 0
    ? `${alertCount} ${alertCount === 1 ? "device needs" : "devices need"} attention · ${house.devices.length} total`
    : `All good — ${house.devices.length - offlineCount} of ${house.devices.length} devices online · ${fmtPower(totalPower)} total`;

  return (
    <div className="panel-stack devices-view">
      <SummaryBanner
        tone={summaryTone}
        icon={alertCount > 0 ? "⚠" : "✓"}
        text={summaryText}
        subtext={`${activeCount} active now · ${fmtPower(totalPower)} electrical load`}
      />

      <div className="device-filters">
        <div className="search-field">
          <span className="search-icon" aria-hidden="true">⌕</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search devices by name, room or state…"
            aria-label="Search devices"
          />
          {query && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              ✕
            </button>
          )}
        </div>

        <div className="filter-row">
          <select
            value={roomFilter}
            onChange={(e) => setRoomFilter(e.target.value)}
            aria-label="Filter by room"
            className="room-filter-select"
          >
            <option value="all">All rooms ({house.devices.length})</option>
            {groups.map((g) => {
              const count = house.devices.filter((d) => (d.room ?? "") === g.id).length;
              if (!count) return null;
              return <option key={g.id} value={g.id}>{g.name} ({count})</option>;
            })}
          </select>

          <div className="segmented small status-filter" role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map((sf) => (
              <button
                key={sf.id}
                type="button"
                className={statusFilter === sf.id ? "active" : ""}
                aria-pressed={statusFilter === sf.id}
                onClick={() => setStatusFilter(sf.id)}
              >
                {sf.label}
              </button>
            ))}
          </div>
        </div>

        {isFiltered && (
          <div className="filter-summary">
            <span className="muted small">
              Showing {filteredDevices.length} of {house.devices.length} devices
            </span>
            <button
              type="button"
              className="ghost small"
              onClick={() => { setQuery(""); setRoomFilter("all"); setStatusFilter("all"); }}
            >
              Reset filters
            </button>
          </div>
        )}
      </div>

      <CollapsibleSection
        title="Devices"
        open={sections.list}
        onToggle={() => toggleSection("list")}
        badge={`${filteredDevices.length}`}
      >
        {filteredDevices.length === 0 ? (
          <p className="panel-note">No devices match your current search or filter.</p>
        ) : (
          <div className="device-groups">
            {groups.map((g) => {
              const list = filteredDevices.filter((d) => (d.room ?? "") === g.id);
              if (!list.length) return null;
              return (
                <div key={g.id} className="device-group">
                  <h4>{g.name}</h4>
                  {list.map((d) => {
                    const st = snapshot?.devices[d.id];
                    const meta = deviceMeta.get(d.id);
                    const health = meta?.health ?? "ok";
                    const ring = PIN_STATE_COLOR[health];
                    const kindLabel = deviceKindLabel(d.kind);
                    const showKind = kindLabel.toLowerCase() !== d.name.toLowerCase();
                    return (
                      <button
                        key={d.id}
                        type="button"
                        className={`device-row ${selected === d.id ? "selected" : ""} ${meta?.active ? "active" : ""} state-${health}`}
                        onClick={() => onSelect(d.id)}
                      >
                        <span
                          className="device-row-icon"
                          style={{ borderColor: ring, color: ring }}
                          title={`${kindLabel} · ${d.zone} zone`}
                        >
                          <DeviceIcon kind={d.kind} size={13} />
                          <span className="device-row-zone" style={{ background: ZONE_COLOR[d.zone] }} aria-hidden="true" />
                        </span>
                        <span className="name">
                          {d.name}
                          {showKind && <span className="device-row-kind"> · {kindLabel}</span>}
                        </span>
                        <span className="power">{st ? fmtPower(st.power_w) : "–"}</span>
                        <span className="muted state">{meta?.stateLine ?? summary(d, st)}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection
        title="Recent event log"
        open={sections.events}
        onToggle={() => toggleSection("events")}
        badge={`${events.length}`}
      >
        {events.length === 0 ? (
          <p className="panel-note">No device events recorded yet.</p>
        ) : (
          <ul className="events">
            {events.map((e, i) => (
              <li key={i} onClick={() => onSelect(e.device)}>
                <span className="event-time">{fmtTimeAgo(e.ts, now)}</span>{" "}
                <b>{e.name}</b> {e.event.replace(/_/g, " ")}
                {e.by ? <span className="muted"> · by {e.by}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </CollapsibleSection>
    </div>
  );
}
