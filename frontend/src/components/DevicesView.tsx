import { ICONS, isActive, summary, ZONE_COLOR } from "../devices";
import { fmtPower, fmtTime } from "../format";
import type { House, Snapshot } from "../types";

/** Every device in the house, grouped by where it is. */
export function DevicesView({ house, snapshot, selected, onSelect }: {
  house: House;
  snapshot: Snapshot | null;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const groups: { id: string; name: string }[] = [
    ...house.rooms.map((r) => ({ id: r.id, name: r.name })),
    { id: "", name: "Outdoors & people" },
  ];
  const events = snapshot?.device_events ?? [];
  const total = Object.values(snapshot?.devices ?? {}).reduce((a, s) => a + s.power_w, 0);
  return (
    <div className="col">
      <section className="card">
        <div className="card-head">
          <h2>Devices</h2>
          <span className="muted small">{house.devices.length} devices · {fmtPower(total)} total</span>
        </div>
        <div className="device-groups">
          {groups.map((g) => {
            const list = house.devices.filter((d) => (d.room ?? "") === g.id);
            if (!list.length) return null;
            return (
              <div key={g.id} className="device-group">
                <h3>{g.name}</h3>
                {list.map((d) => {
                  const st = snapshot?.devices[d.id];
                  return (
                    <button key={d.id} className={`device-row ${selected === d.id ? "selected" : ""} ${isActive(d, st) ? "active" : ""}`}
                      onClick={() => onSelect(d.id)}>
                      <span className="zone-dot" style={{ background: ZONE_COLOR[d.zone] }} title={`${d.zone} zone`} />
                      <span className="icon">{ICONS[d.kind] ?? "•"}</span>
                      <span className="name">{d.name}</span>
                      <span className="muted state">{summary(d, st)}</span>
                      <span className="power">{st ? fmtPower(st.power_w) : ""}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </section>
      <section className="card">
        <div className="card-head"><h2>Event log</h2></div>
        {events.length === 0 && <p className="muted">No events yet.</p>}
        <ul className="events">
          {events.map((e, i) => (
            <li key={i} onClick={() => onSelect(e.device)}>
              <span className="muted">{fmtTime(e.ts)}</span> <b>{e.name}</b> {e.event.replace(/_/g, " ")}
              {e.by ? <span className="muted"> · by {e.by}</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
