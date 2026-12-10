import { ZONE_COLOR } from "../devices";
import { humidityColor, powerColor, residualColor, temperatureColor } from "../format";
import type { Overlay } from "../three/House3D";
import type { WorkMode, ZoneId } from "../types";

const ZONES: { id: ZoneId; label: string }[] = [
  { id: "main", label: "Home" },
  { id: "iot", label: "IoT" },
  { id: "cameras", label: "Cameras" },
  { id: "servers", label: "Servers" },
  { id: "infra", label: "Infrastructure" },
  { id: "guest", label: "Guests" },
];

const TEMP_GRADIENT = `linear-gradient(90deg, ${[15, 18, 21, 24, 27].map(temperatureColor).join(", ")})`;
const HUMIDITY_GRADIENT = `linear-gradient(90deg, ${[25, 45, 65, 85].map(humidityColor).join(", ")})`;
const POWER_GRADIENT = `linear-gradient(90deg, ${[0, 625, 1250, 1875, 2500].map(powerColor).join(", ")})`;
const RESIDUAL_GRADIENT = `linear-gradient(90deg, ${[-1000, -500, -1, 1, 500, 1000].map(residualColor).join(", ")})`;

export function Legend({ mode, overlay }: { mode: WorkMode; overlay: Overlay }) {
  if (mode === "network") {
    return (
      <div className="hud-legend glass" aria-label="Network legend">
        <div className="legend-title">
          <span>Network zones</span>
          <span className="muted">VLAN flow colours</span>
        </div>
        <div className="legend-swatches">
          {ZONES.map((z) => (
            <span key={z.id} className="legend-item">
              <i style={{ background: ZONE_COLOR[z.id] }} />
              {z.label}
            </span>
          ))}
          <span className="legend-item">
            <i style={{ background: "#ef4444" }} />
            Blocked
          </span>
          <span className="legend-item">
            <i style={{ background: "#f43f5e" }} />
            Under attack
          </span>
        </div>
      </div>
    );
  }

  if (overlay === "temperature") {
    return (
      <div className="hud-legend glass" aria-label="Temperature legend">
        <div className="legend-title">
          <span>Temperature</span>
          <span className="muted">21°C comfort</span>
        </div>
        <div className="legend-bar" style={{ background: TEMP_GRADIENT }} />
        <div className="legend-ticks">
          <span>15°C</span>
          <span>21°C</span>
          <span>27°C</span>
        </div>
      </div>
    );
  }

  if (overlay === "humidity") {
    return (
      <div className="hud-legend glass" aria-label="Humidity legend">
        <div className="legend-title">
          <span>Humidity</span>
          <span className="muted">relative %</span>
        </div>
        <div className="legend-bar" style={{ background: HUMIDITY_GRADIENT }} />
        <div className="legend-ticks">
          <span>25%</span>
          <span>55%</span>
          <span>85%</span>
        </div>
      </div>
    );
  }

  if (overlay === "power") {
    return (
      <div className="hud-legend glass" aria-label="Power legend">
        <div className="legend-title">
          <span>Power</span>
          <span className="muted">electrical load</span>
        </div>
        <div className="legend-bar" style={{ background: POWER_GRADIENT }} />
        <div className="legend-ticks">
          <span>0 W</span>
          <span>1.2 kW</span>
          <span>2.5 kW</span>
        </div>
      </div>
    );
  }

  if (overlay === "residual") {
    return (
      <div className="hud-legend glass" aria-label="Heat loss legend">
        <div className="legend-title">
          <span>Heat loss</span>
          <span className="muted">unexplained heat</span>
        </div>
        <div className="legend-bar" style={{ background: RESIDUAL_GRADIENT }} />
        <div className="legend-ticks">
          <span>−1 kW</span>
          <span>0</span>
          <span>+1 kW</span>
        </div>
      </div>
    );
  }

  return (
    <div className="hud-legend glass" aria-label="Room status legend">
      <div className="legend-title">
        <span>Room status</span>
        <span className="muted">floor glow</span>
      </div>
      <div className="legend-swatches">
        <span className="legend-item"><i style={{ background: "#22c55e" }} />OK</span>
        <span className="legend-item"><i style={{ background: "#f59e0b" }} />Warning</span>
        <span className="legend-item"><i style={{ background: "#ef4444" }} />Alert</span>
        {mode === "lab" && (
          <>
            <span className="legend-item"><i style={{ background: "#ef4444" }} />Blocked</span>
            <span className="legend-item"><i style={{ background: "#f43f5e" }} />Attack</span>
          </>
        )}
      </div>
    </div>
  );
}
