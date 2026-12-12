// Simulation timestamps are UTC epoch seconds; always render them in UTC.
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const dayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export const fmtTime = (ts: number) => timeFmt.format(ts * 1000);
export const fmtDay = (ts: number) => dayFmt.format(ts * 1000);

export const fmtPower = (w: number) => (Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(1)} kW` : `${Math.round(w)} W`);

export const fmtSignedPower = (w: number) => {
  const rounded = Math.round(w);
  if (rounded === 0) return "0 W";
  const sign = rounded > 0 ? "+" : "−";
  const abs = Math.abs(w);
  return abs >= 1000 ? `${sign}${(abs / 1000).toFixed(1)} kW` : `${sign}${Math.round(abs)} W`;
};

export const fmtDuration = (seconds: number) => {
  const m = Math.round(Math.max(0, seconds) / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** Format a simulated timestamp as "10:42 (8 min ago)" when `now` is known. */
export function fmtTimeAgo(ts: number, now?: number | null): string {
  const clock = fmtTime(ts);
  if (now == null) return clock;
  const diff = Math.max(0, Math.round(now - ts));
  if (diff < 60) return `${clock} (just now)`;
  return `${clock} (${fmtDuration(diff)} ago)`;
}

/** Format a network bitrate with units. */
export const fmtRate = (kbps: number | undefined | null) => {
  if (kbps == null || kbps <= 0) return "0 kbit/s";
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${kbps >= 10 ? Math.round(kbps) : kbps.toFixed(1)} kbit/s`;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Cold blue → comfortable green → hot red, around a 21 °C comfort point. */
export function temperatureColor(t: number): string {
  const x = clamp((t - 15) / 12, 0, 1); // 15 °C .. 27 °C
  const hue = x < 0.5 ? 215 - (215 - 150) * (x / 0.5) : 150 - 150 * ((x - 0.5) / 0.5);
  return `hsl(${hue.toFixed(0)} 65% 42%)`;
}

export function humidityColor(rh: number): string {
  const x = clamp((rh - 25) / 60, 0, 1);
  return `hsl(${(40 + 170 * x).toFixed(0)} 55% ${(46 - 10 * x).toFixed(0)}%)`;
}

export function powerColor(w: number): string {
  const x = clamp(w / 2500, 0, 1);
  return `hsl(38 ${(20 + 70 * x).toFixed(0)}% ${(22 + 26 * x).toFixed(0)}%)`;
}

export function residualColor(w: number): string {
  const x = clamp(Math.abs(w) / 1000, 0, 1);
  return w < 0 ? `hsl(210 ${(15 + 70 * x).toFixed(0)}% ${(26 + 22 * x).toFixed(0)}%)`
    : `hsl(8 ${(15 + 70 * x).toFixed(0)}% ${(26 + 22 * x).toFixed(0)}%)`;
}
