import { useState } from "react";
import { AlertsPanel } from "./components/AlertsPanel";
import { DevicePanel } from "./components/DevicePanel";
import { DevicesView } from "./components/DevicesView";
import { Header } from "./components/Header";
import { NetworkView } from "./components/NetworkView";
import { RoomPanel } from "./components/RoomPanel";
import { ScenarioLab } from "./components/ScenarioLab";
import { type FloorView, House3D, type Layers, type Overlay } from "./three/House3D";
import { deviceFloor } from "./three/placement";
import type { Selection } from "./types";
import { useTwin } from "./useTwin";

type Sheet = "devices" | "network" | null;

const VIEWS: { id: FloorView; label: string }[] = [
  { id: "ground", label: "Ground floor" },
  { id: "upper", label: "Upper floor" },
  { id: "exploded", label: "Both floors" },
];
const OVERLAYS: { id: Overlay; label: string }[] = [
  { id: "model", label: "Model" },
  { id: "temperature", label: "Temperature" },
  { id: "humidity", label: "Humidity" },
  { id: "power", label: "Power" },
  { id: "residual", label: "Model residual" },
];

export default function App() {
  const { house, snapshot, history, connected } = useTwin();
  const [selected, setSelected] = useState<Selection | null>(null);
  const [view, setView] = useState<FloorView>("ground");
  const [overlay, setOverlay] = useState<Overlay>("model");
  const [layers, setLayers] = useState<Layers>({ devices: true, flows: true, labels: true });
  const [sheet, setSheet] = useState<Sheet>(null);
  const [lab, setLab] = useState(false);
  const [focusKey, setFocusKey] = useState(0);

  if (!house) {
    return <div className="loading">{connected ? "Loading twin…" : "Connecting to the twin service on :8000…"}</div>;
  }

  const floorOf = (s: Selection) => s.type === "room"
    ? house.rooms.find((r) => r.id === s.id)?.floor
    : (() => { const d = house.devices.find((x) => x.id === s.id); return d ? deviceFloor(d, house) : undefined; })();

  const select = (s: Selection | null) => {
    setSelected(s);
    if (s) {
      const f = floorOf(s);
      if (f === 1 && view === "ground") setView("upper");
      if (f === 0 && view === "upper") setView("ground");
    }
    setFocusKey((k) => k + 1);
  };
  const changeView = (v: FloorView) => {
    setView(v);
    setSelected(null);
    setFocusKey((k) => k + 1);
  };

  const room = selected?.type === "room" ? house.rooms.find((r) => r.id === selected.id) : undefined;
  const device = selected?.type === "device" ? house.devices.find((d) => d.id === selected.id) : undefined;
  const activeAlerts = (snapshot?.alerts ?? []).filter((a) => a.resolved_at == null).length;

  return (
    <div className="stage">
      <House3D house={house} snapshot={snapshot} selected={selected} onSelect={select}
        view={view} overlay={overlay} layers={layers} focusKey={focusKey} />

      <div className="hud hud-top"><Header house={house} snapshot={snapshot} connected={connected} /></div>

      <div className="hud hud-toolbar">
        <div className="segmented">
          {VIEWS.map((v) => (
            <button key={v.id} className={view === v.id ? "active" : ""} onClick={() => changeView(v.id)}>{v.label}</button>
          ))}
        </div>
        <div className="segmented small">
          {OVERLAYS.map((o) => (
            <button key={o.id} className={overlay === o.id ? "active" : ""} onClick={() => setOverlay(o.id)}>{o.label}</button>
          ))}
        </div>
        <div className="layer-toggles">
          {(Object.keys(layers) as (keyof Layers)[]).map((k) => (
            <label key={k}>
              <input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} />
              {k === "flows" ? "data flows" : k}
            </label>
          ))}
        </div>
        <button className="ghost" onClick={() => select(null)} title="Back to the overview">⟲ Overview</button>
      </div>

      <div className="hud hud-dock">
        <button className={sheet === "devices" ? "active" : ""} onClick={() => setSheet(sheet === "devices" ? null : "devices")}>
          📋 Devices <span className="muted">{house.devices.length}</span>
        </button>
        <button className={sheet === "network" ? "active" : ""} onClick={() => setSheet(sheet === "network" ? null : "network")}>
          🛡 Network & security
        </button>
        <button className={lab ? "active" : ""} onClick={() => setLab(!lab)}>🧪 Scenario lab</button>
      </div>

      {!sheet && (
        <div className="hud hud-alerts">
          <AlertsPanel alerts={snapshot?.alerts ?? []} house={house} now={snapshot?.ts ?? null} onSelect={select} compact />
        </div>
      )}

      {lab && (
        <div className="hud hud-lab">
          <ScenarioLab house={house} selected={room?.id ?? "living"} faults={snapshot?.faults ?? {}} />
        </div>
      )}

      {sheet && (
        <div className="hud hud-sheet">
          <button className="close" onClick={() => setSheet(null)} aria-label="Close">✕</button>
          {sheet === "devices"
            ? <DevicesView house={house} snapshot={snapshot} selected={device?.id ?? null} onSelect={(id) => select({ type: "device", id })} />
            : <NetworkView house={house} snapshot={snapshot} onSelectDevice={(id) => select({ type: "device", id })} />}
        </div>
      )}

      {(room || device) && (
        <aside className="hud hud-drawer" key={selected?.id}>
          <button className="close" onClick={() => select(null)} aria-label="Close">✕</button>
          {room && <RoomPanel spec={room} live={snapshot?.rooms[room.id]} points={history[room.id] ?? []} />}
          {device && <DevicePanel spec={device} house={house} snapshot={snapshot} />}
        </aside>
      )}

      {!room && !device && !sheet && (
        <div className="hud hud-hint muted">
          Drag to orbit · scroll to zoom · click a room or a device · {activeAlerts ? `${activeAlerts} active alert(s)` : "all quiet"}
        </div>
      )}
    </div>
  );
}
