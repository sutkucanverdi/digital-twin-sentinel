import { fmtPower, humidityColor, powerColor, residualColor, temperatureColor } from "../format";
import type { House, RoomLive, RoomSpec, Snapshot } from "../types";

export type ColorMode = "temperature" | "humidity" | "power" | "residual";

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
  const len = Math.min(r.window_m2 / 1.4, (r.window_facing === "N" || r.window_facing === "S" ? r.w : r.h) * 0.7);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  switch (r.window_facing) {
    case "N": return { x1: cx - len / 2, y1: r.y, x2: cx + len / 2, y2: r.y };
    case "S": return { x1: cx - len / 2, y1: r.y + r.h, x2: cx + len / 2, y2: r.y + r.h };
    case "E": return { x1: r.x + r.w, y1: cy - len / 2, x2: r.x + r.w, y2: cy + len / 2 };
    case "W": return { x1: r.x, y1: cy - len / 2, x2: r.x, y2: cy + len / 2 };
  }
}

interface Props {
  house: House;
  snapshot: Snapshot | null;
  selected: string;
  onSelect: (id: string) => void;
  mode: ColorMode;
  onModeChange: (m: ColorMode) => void;
}

export function FloorPlan({ house, snapshot, selected, onSelect, mode, onModeChange }: Props) {
  const pad = 0.4;
  return (
    <section className="card floorplan">
      <div className="card-head">
        <h2>Floor plan</h2>
        <div className="segmented small">
          {MODES.map((m) => (
            <button key={m.id} className={mode === m.id ? "active" : ""} onClick={() => onModeChange(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
      </div>

      <svg viewBox={`${-pad} ${-pad} ${house.width_m + 2 * pad} ${house.depth_m + 2 * pad}`} className="plan">
        {house.rooms.map((r) => {
          const live = snapshot?.rooms[r.id];
          const isSel = r.id === selected;
          const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
          const small = r.w < 2.5;
          return (
            <g key={r.id} className={`room ${isSel ? "selected" : ""} ${live?.status ?? ""}`} onClick={() => onSelect(r.id)}>
              <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={fill(mode, live)} className="room-fill" />
              <text x={cx} y={cy - 0.75} className="room-name" fontSize={small ? 0.28 : 0.36}>{r.name}</text>
              {live && (
                <>
                  <text x={cx} y={cy + 0.15} className="room-value" fontSize={small ? 0.55 : 0.8}>
                    {mode === "humidity" ? `${live.humidity.toFixed(0)}%`
                      : mode === "power" ? fmtPower(live.power_w)
                      : mode === "residual" ? `${live.q_dist_w > 0 ? "+" : ""}${live.q_dist_w} W`
                      : `${live.temperature.toFixed(1)}°`}
                  </text>
                  <text x={cx} y={cy + 0.75} className="room-sub" fontSize={small ? 0.24 : 0.3}>
                    {live.hvac_mode === "off" ? "HVAC off" : `→ ${live.setpoint.toFixed(1)}°`}
                    {live.hvac_state === "heating" ? " 🔥" : live.hvac_state === "cooling" ? " ❄" : ""}
                    {live.occupancy ? " 👤" : ""}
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
        <rect x={0} y={0} width={house.width_m} height={house.depth_m} className="outer-wall" />
        {house.rooms.map((r) => {
          const s = windowSegment(r);
          return <line key={`w-${r.id}`} {...s} className="window" />;
        })}
        <text x={house.width_m + 0.1} y={-0.1} className="compass" fontSize={0.3}>N ↑</text>
      </svg>
      <Legend mode={mode} />
    </section>
  );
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
    </div>
  );
}
