import {
  Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { fmtSignedPower, fmtTime } from "../format";
import type { Forecast, HistoryPoint } from "../types";

const axis = { stroke: "#94a3b8", fontSize: 11 };
const tooltipStyle = {
  background: "#0f172a",
  border: "1px solid rgba(148, 163, 184, 0.35)",
  borderRadius: 8,
  fontSize: 12,
  color: "#e2e8f0",
};

interface Row {
  ts: number;
  measured?: number;
  twin?: number;
  setpoint?: number;
  forecast?: number;
  whatif?: number;
}

export function TemperatureChart({ points, roomId, forecast, whatif }: {
  points: HistoryPoint[];
  roomId: string;
  forecast: Forecast | null;
  whatif: Forecast | null;
}) {
  const rows: Row[] = points.map((p) => ({
    ts: p.ts,
    measured: p.temperature,
    twin: p.twin_temperature,
    setpoint: p.hvac_mode === "off" ? undefined : p.setpoint,
  }));
  const last = points[points.length - 1];
  if (last && forecast?.rooms[roomId]?.length) {
    rows.push({
      ts: last.ts,
      forecast: last.twin_temperature,
      whatif: whatif ? last.twin_temperature : undefined,
    });
    forecast.t.forEach((ts, i) => {
      rows.push({ ts, forecast: forecast.rooms[roomId][i], whatif: whatif?.rooms[roomId]?.[i] });
    });
  }

  return (
    <div className="chart-wrap">
      <div className="chart-legend" aria-label="Temperature chart legend">
        <span className="chart-legend-item">
          <i className="swatch solid" style={{ borderColor: "#38bdf8" }} />
          Sensor
        </span>
        <span className="chart-legend-item">
          <i className="swatch dashed" style={{ borderColor: "#f472b6" }} />
          Twin estimate
        </span>
        <span className="chart-legend-item">
          <i className="swatch dotted" style={{ borderColor: "#a78bfa" }} />
          Forecast
        </span>
        <span className="chart-legend-item">
          <i className="swatch dotted" style={{ borderColor: "#94a3b8" }} />
          Setpoint
        </span>
        {whatif && (
          <span className="chart-legend-item">
            <i className="swatch dotted" style={{ borderColor: "#facc15" }} />
            What-if
          </span>
        )}
      </div>
      <ResponsiveContainer width="100%" height={225}>
        <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 2, left: -6 }}>
          <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
          <XAxis dataKey="ts" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmtTime} {...axis} />
          <YAxis domain={["auto", "auto"]} unit="°C" width={46} {...axis} />
          <Tooltip
            contentStyle={tooltipStyle}
            labelFormatter={(v) => fmtTime(Number(v))}
            formatter={(v) => (typeof v === "number" ? `${v.toFixed(2)} °C` : v)}
          />
          <Line dataKey="setpoint" name="Setpoint" stroke="#94a3b8" strokeDasharray="2 4" dot={false} type="stepAfter" isAnimationActive={false} />
          <Line dataKey="measured" name="Sensor" stroke="#38bdf8" dot={false} strokeWidth={2} isAnimationActive={false} />
          <Line dataKey="twin" name="Twin estimate" stroke="#f472b6" dot={false} strokeWidth={1.6} strokeDasharray="5 3" isAnimationActive={false} />
          <Line dataKey="forecast" name="Forecast" stroke="#a78bfa" dot={false} strokeDasharray="2 3" strokeWidth={2} isAnimationActive={false} />
          {whatif && (
            <Line dataKey="whatif" name="What-if" stroke="#facc15" dot={false} strokeDasharray="2 3" strokeWidth={2} isAnimationActive={false} />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ResidualChart({ points, threshold }: { points: HistoryPoint[]; threshold: number }) {
  const rows = points.map((p) => ({ ts: p.ts, q: p.q_dist_w }));
  return (
    <div className="chart-wrap">
      <div className="chart-legend" aria-label="Unexplained heat flow legend">
        <span className="chart-legend-item">
          <i className="swatch solid" style={{ borderColor: "#fb923c" }} />
          Unexplained heat flow (W)
        </span>
        <span className="chart-legend-item">
          <i className="swatch dashed" style={{ borderColor: "#f87171" }} />
          Alert threshold (±{threshold} W)
        </span>
      </div>
      <ResponsiveContainer width="100%" height={148}>
        <ComposedChart data={rows} margin={{ top: 10, right: 12, bottom: 2, left: 0 }}>
          <CartesianGrid stroke="#1e293b" strokeDasharray="3 3" />
          <XAxis dataKey="ts" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmtTime} {...axis} />
          <YAxis
            {...axis}
            width={50}
            domain={[(min: number) => Math.min(min, -threshold * 1.45), (max: number) => Math.max(max, threshold * 1.45)]}
            tickFormatter={(v) => `${Math.round(v)} W`}
          />
          <Tooltip
            contentStyle={tooltipStyle}
            labelFormatter={(v) => fmtTime(Number(v))}
            formatter={(v) => (typeof v === "number" ? fmtSignedPower(v) : v)}
          />
          <ReferenceLine
            y={threshold}
            stroke="#f87171"
            strokeDasharray="4 4"
            label={{ value: `+${threshold} W alert`, position: "insideTopRight", fill: "#fca5a5", fontSize: 11 }}
          />
          <ReferenceLine
            y={-threshold}
            stroke="#f87171"
            strokeDasharray="4 4"
            label={{ value: `−${threshold} W alert`, position: "insideBottomRight", fill: "#fca5a5", fontSize: 11 }}
          />
          <ReferenceLine y={0} stroke="#475569" />
          <Area dataKey="q" name="Unexplained heat" stroke="#fb923c" fill="#fb923c33" strokeWidth={1.6} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
