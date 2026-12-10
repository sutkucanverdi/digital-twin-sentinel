import { ICONS, isActive, summary, ZONE_COLOR } from "../devices";
import { fmtPower, humidityColor, powerColor, residualColor, temperatureColor } from "../format";
import type { Extra, House, RoomLive, RoomSpec, Snapshot } from "../types";

export type ColorMode = "temperature" | "humidity" | "power" | "residual";
export type Selection = { type: "room" | "device"; id: string };

const MODES: { id: ColorMode; label: string }[] = [
  { id: "temperature", label: "Temperature" },
  { id: "humidity", label: "Humidity" },
  { id: "power", label: "Power" },
  { id: "residual", label: "Model residual" },
];

function fill(mode: ColorMode, live?: RoomLive) {
  if (!live) return "#1f2937";
  switch (mode) {
    case "temperature": return temperatureColor(live.temperature);
    case "humidity": return humidityColor(live.humidity);
    case "power": return powerColor(live.power_w);
    case "residual": return residualColor(live.q_dist_w);
  }
}

function windowSegment(r: RoomSpec) {
  if (!r.window_facing) return null;
  const len = Math.min(r.window_m2 / 1.4, (r.window_facing === "N" || r.window_facing === "S" ? r.w : r.h) * 0.7);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  switch (r.window_facing) {
    case "N": return { x1: cx - len / 2, y1: r.y, x2: cx + len / 2, y2: r.y };
    case "S": return { x1: cx - len / 2, y1: r.y + r.h, x2: cx + len / 2, y2: r.y + r.h };
    case "E": return { x1: r.x + r.w, y1: cy - len / 2, x2: r.x + r.w, y2: cy + len / 2 };
    case "W": return { x1: r.x, y1: cy - len / 2, x2: r.x, y2: cy + len / 2 };
  }
}

const EXTRA_LABEL: Partial<Record<Extra["kind"], string>> = {
  garden: "Garden", driveway: "Driveway", terrace: "Roof terrace (over the garage)",
};

interface Props {
  house: House;
  snapshot: Snapshot | null;
  selected: Selection;
  onSelect: (s: Selection) => void;
  floor: number;
  onFloorChange: (f: number) => void;
  mode: ColorMode;
  onModeChange: (m: ColorMode) => void;
}

export function FloorPlan({ house, snapshot, selected, onSelect, floor, onFloorChange, mode, onModeChange }: Props) {
  const pad = 0.5;
  const rooms = house.rooms.filter((r) => r.floor === floor);
  const extras = house.extras.filter((e) => e.floor === floor);
  const all = [...house.rooms, ...house.extras];
  const minX = Math.min(0, ...all.map((e) => e.x));
  const minY = Math.min(0, ...all.map((e) => e.y));
  const maxX = Math.max(house.width_m, ...all.map((e) => e.x + e.w));
  const maxY = Math.max(house.depth_m, ...all.map((e) => e.y + e.h));
  const outline = rooms.length ? {
    x: Math.min(...rooms.map((r) => r.x)), y: Math.min(...rooms.map((r) => r.y)),
    x2: Math.max(...rooms.map((r) => r.x + r.w)), y2: Math.max(...rooms.map((r) => r.y + r.h)),
  } : null;
  const devices = house.devices.filter((d) => d.floor === floor && d.kind !== "phone" && d.kind !== "light");
  const lights = house.devices.filter((d) => d.kind === "light" && d.floor === floor);
  const roomById = Object.fromEntries(house.rooms.map((r) => [r.id, r]));

  return (
    <section className="card floorplan">
      <div className="card-head">
        <div className="segmented">
          {house.floors.map((f) => (
            <button key={f.level} className={floor === f.level ? "active" : ""} onClick={() => onFloorChange(f.level)}>
              {f.name}
            </button>
          ))}
        </div>
        <div className="segmented small">
          {MODES.map((m) => (
            <button key={m.id} className={mode === m.id ? "active" : ""} onClick={() => onModeChange(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <svg viewBox={`${minX - pad} ${minY - pad} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`} className="plan">
        {floor > 0 && (
          // the ground floor's footprint, for orientation
          <rect x={0} y={0} width={house.width_m} height={house.depth_m} className="footprint" />
        )}
        {extras.filter((e) => EXTRA_LABEL[e.kind]).map((e, i) => (
          <g key={`x${i}`}>
            <rect x={e.x} y={e.y} width={e.w} height={e.h} className={`outdoor ${e.kind}`} />
            <text x={e.x + e.w / 2} y={e.y + 0.55} className="extra-label" fontSize={0.34}>{EXTRA_LABEL[e.kind]}</text>
          </g>
        ))}
        {rooms.map((r) => {
          const live = snapshot?.rooms[r.id];
          const isSel = selected.type === "room" && r.id === selected.id;
          const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
          const small = r.w < 3.6;
          return (
            <g key={r.id} className={`room ${isSel ? "selected" : ""} ${live?.status ?? ""}`}
              onClick={() => onSelect({ type: "room", id: r.id })}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={fill(mode, live)} className="room-fill" />
              <text x={cx} y={cy - 0.7} className="room-name" fontSize={small ? 0.3 : 0.36}>{r.name}</text>
              {live && (
                <>
                  <text x={cx} y={cy + 0.15} className="room-value" fontSize={small ? 0.62 : 0.8}>
                    {valueText(mode, live)}
                  </text>
                  <text x={cx} y={cy + 0.7} className="room-sub" fontSize={small ? 0.26 : 0.3}>
                    {subText(live, r)}
                  </text>
                  {live.status !== "ok" && (
                    <g className="badge">
                      <circle cx={r.x + r.w - 0.45} cy={r.y + 0.45} r={0.28} />
                      <text x={r.x + r.w - 0.45} y={r.y + 0.56} fontSize={0.32}>!</text>
                    </g>
                  )}
                </>
              )}
            </g>
          );
        })}
        {extras.filter((e) => e.kind === "stairs").map((e, i) => (
          <g key={`s${i}`} className="stairs">
            {Array.from({ length: 8 }, (_, k) => (
              <line key={k} x1={e.x} x2={e.x + e.w} y1={e.y + (k * e.h) / 8} y2={e.y + (k * e.h) / 8} />
            ))}
            <rect x={e.x} y={e.y} width={e.w} height={e.h} />
          </g>
        ))}
        {outline && (
          <rect x={outline.x} y={outline.y} width={outline.x2 - outline.x} height={outline.y2 - outline.y} className="outer-wall" />
        )}
        {rooms.map((r) => {
          const s = windowSegment(r);
          return s && <line key={`w-${r.id}`} {...s} className="window" />;
        })}
        {extras.filter((e) => e.kind === "entrance" || e.kind === "garage_door").map((e, i) => {
          const open = e.kind === "garage_door" && Boolean(snapshot?.devices.garage_door?.open);
          return (
            <g key={`e${i}`}>
              <line x1={e.x} y1={e.y} x2={e.x + e.w} y2={e.y + e.h} className={`${e.kind} ${open ? "open" : ""}`} />
              <text x={e.x + e.w / 2} y={e.y - 0.15} className="extra-label" fontSize={0.26}>
                {e.kind === "entrance" ? "Front door" : open ? "Garage door · OPEN" : "Garage door"}
              </text>
            </g>
          );
        })}
        {lights.map((d) => {
          const on = Boolean(snapshot?.devices[d.id]?.on);
          const r = d.room ? roomById[d.room] : null;
          return on && r ? <circle key={d.id} cx={r.x + 0.3} cy={r.y + 0.3} r={0.13} className="light-on" /> : null;
        })}
        {devices.map((d) => {
          const st = snapshot?.devices[d.id];
          const active = isActive(d, st);
          const isSel = selected.type === "device" && selected.id === d.id;
          return (
            <g key={d.id} className={`device ${active ? "active" : ""} ${isSel ? "selected" : ""} ${st?.online === false ? "offline" : ""}`}
              onClick={() => onSelect({ type: "device", id: d.id })}>
              <title>{`${d.name}: ${summary(d, st)}`}</title>
              <circle cx={d.x} cy={d.y} r={0.3} style={{ stroke: ZONE_COLOR[d.zone] }} />
              <text x={d.x} y={d.y + 0.11} fontSize={0.3}>{ICONS[d.kind] ?? "•"}</text>
            </g>
          );
        })}
        <text x={maxX + 0.3} y={minY - 0.1} className="compass" fontSize={0.3}>N ↑</text>
      </svg>
      <Legend mode={mode} />
    </section>
  );
}

function valueText(mode: ColorMode, live: RoomLive) {
  switch (mode) {
    case "humidity": return `${live.humidity.toFixed(0)}%`;
    case "power": return fmtPower(live.power_w);
    case "residual": return `${live.q_dist_w > 0 ? "+" : ""}${live.q_dist_w} W`;
    default: return `${live.temperature.toFixed(1)}°`;
  }
}

function subText(live: RoomLive, r: RoomSpec) {
  const target = r.radiator_w === 0 ? "unheated" : live.hvac_mode === "off" ? "TRV off" : `→ ${live.setpoint.toFixed(1)}°`;
  const rad = live.heating ? ` ♨ ${live.valve.toFixed(0)}%` : "";
  return `${target}${rad}${live.occupancy ? " 👤" : ""}`;
}

function Legend({ mode }: { mode: ColorMode }) {
  const stops = {
    temperature: [15, 18, 21, 24, 27].map((v) => ({ c: temperatureColor(v), l: `${v}°` })),
    humidity: [25, 40, 55, 70, 85].map((v) => ({ c: humidityColor(v), l: `${v}%` })),
    power: [0, 600, 1200, 1800, 2500].map((v) => ({ c: powerColor(v), l: fmtPower(v) })),
    residual: [-1000, -500, 0, 500, 1000].map((v) => ({ c: residualColor(v), l: `${v > 0 ? "+" : ""}${v}` })),
  }[mode];
  return (
    <div className="legend">
      {stops.map((s) => (
        <span key={s.l}><i style={{ background: s.c }} />{s.l}</span>
      ))}
      {mode === "residual" && <span className="muted">W of heat the twin's model can't explain</span>}
      <span className="legend-sep" />
      {(Object.keys(ZONE_COLOR) as (keyof typeof ZONE_COLOR)[]).filter((z) => z !== "guest").map((z) => (
        <span key={z}><i className="ring" style={{ borderColor: ZONE_COLOR[z] }} />{z}</span>
      ))}
    </div>
  );
}
