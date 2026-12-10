import {
  Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { fmtTime } from "../format";
import type { Forecast, HistoryPoint } from "../types";

const axis = { stroke: "#64748b", fontSize: 11 };
const tooltipStyle = { background: "#0f172a", border: "1px solid #334155", borderRadius: 8, fontSize: 12 };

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
    ts: p.ts, measured: p.temperature, twin: p.twin_temperature, setpoint: p.hvac_mode === "off" ? undefined : p.setpoint,
  }));
  const last = points[points.length - 1];
  if (last && forecast?.rooms[roomId]?.length) {
    rows.push({ ts: last.ts, forecast: last.twin_temperature, whatif: whatif ? last.twin_temperature : undefined });
    forecast.t.forEach((ts, i) => {
      rows.push({ ts, forecast: forecast.rooms[roomId][i], whatif: whatif?.rooms[roomId]?.[i] });
    });
  }
  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: -12 }}>
        <CartesianGrid stroke="#1e293b" />
        <XAxis dataKey="ts" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmtTime} {...axis} />
        <YAxis domain={["auto", "auto"]} unit="°" {...axis} />
        <Tooltip contentStyle={tooltipStyle} labelFormatter={(v) => fmtTime(Number(v))}
          formatter={(v) => (typeof v === "number" ? `${v.toFixed(2)} °C` : v)} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Line dataKey="setpoint" name="Setpoint" stroke="#64748b" strokeDasharray="2 4" dot={false} type="stepAfter" isAnimationActive={false} />
        <Line dataKey="measured" name="Sensor" stroke="#38bdf8" dot={false} strokeWidth={1.5} isAnimationActive={false} />
        <Line dataKey="twin" name="Twin estimate" stroke="#f472b6" dot={false} strokeDasharray="5 3" isAnimationActive={false} />
        <Line dataKey="forecast" name="Forecast" stroke="#a78bfa" dot={false} strokeDasharray="1 3" strokeWidth={2} isAnimationActive={false} />
        {whatif && <Line dataKey="whatif" name="What-if" stroke="#facc15" dot={false} strokeDasharray="1 3" strokeWidth={2} isAnimationActive={false} />}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function ResidualChart({ points, threshold }: { points: HistoryPoint[]; threshold: number }) {
  const rows = points.map((p) => ({ ts: p.ts, q: p.q_dist_w }));
  return (
    <ResponsiveContainer width="100%" height={130}>
      <ComposedChart data={rows} margin={{ top: 6, right: 12, bottom: 0, left: -6 }}>
        <CartesianGrid stroke="#1e293b" />
        <XAxis dataKey="ts" type="number" domain={["dataMin", "dataMax"]} tickFormatter={fmtTime} {...axis} />
        <YAxis {...axis} domain={[(min: number) => Math.min(min, -threshold * 1.4), (max: number) => Math.max(max, threshold * 1.4)]}
          tickFormatter={(v) => `${Math.round(v)}`} />
        <Tooltip contentStyle={tooltipStyle} labelFormatter={(v) => fmtTime(Number(v))} formatter={(v) => `${v} W`} />
        <ReferenceLine y={threshold} stroke="#f87171" strokeDasharray="4 4" />
        <ReferenceLine y={-threshold} stroke="#f87171" strokeDasharray="4 4" />
        <ReferenceLine y={0} stroke="#475569" />
        <Area dataKey="q" name="Unexplained heat" stroke="#fb923c" fill="#fb923c33" isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
