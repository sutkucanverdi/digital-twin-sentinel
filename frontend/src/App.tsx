import { useState } from "react";
import { AlertsPanel } from "./components/AlertsPanel";
import { DevicePanel } from "./components/DevicePanel";
import { DevicesView } from "./components/DevicesView";
import { type ColorMode, FloorPlan, type Selection } from "./components/FloorPlan";
import { Header } from "./components/Header";
import { NetworkView } from "./components/NetworkView";
import { RoomPanel } from "./components/RoomPanel";
import { ScenarioLab } from "./components/ScenarioLab";
import { useTwin } from "./useTwin";

type Tab = "house" | "devices" | "network";
const TABS: { id: Tab; label: string }[] = [
  { id: "house", label: "House" },
  { id: "devices", label: "Devices" },
  { id: "network", label: "Network & security" },
];

export default function App() {
  const { house, snapshot, history, connected } = useTwin();
  const [tab, setTab] = useState<Tab>("house");
  const [selected, setSelected] = useState<Selection>({ type: "room", id: "living" });
  const [floor, setFloor] = useState(0);
  const [mode, setMode] = useState<ColorMode>("temperature");

  if (!house) {
    return <div className="loading">{connected ? "Loading twin…" : "Connecting to the twin service on :8000…"}</div>;
  }

  const select = (s: Selection) => {
    setSelected(s);
    const floorOf = s.type === "room"
      ? house.rooms.find((r) => r.id === s.id)?.floor
      : house.devices.find((d) => d.id === s.id)?.floor;
    if (floorOf != null && tab === "house") setFloor(floorOf);
  };
  const selectDevice = (id: string) => select({ type: "device", id });

  const room = house.rooms.find((r) => r.id === selected.id) ?? house.rooms.find((r) => r.id === "living")!;
  const device = selected.type === "device" ? house.devices.find((d) => d.id === selected.id) : undefined;
  const side = device
    ? <DevicePanel spec={device} house={house} snapshot={snapshot} />
    : <RoomPanel spec={room} live={snapshot?.rooms[room.id]} points={history[room.id] ?? []} />;

  return (
    <div className="app">
      <Header house={house} snapshot={snapshot} connected={connected} />
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? "active" : ""} onClick={() => setTab(t.id)}>{t.label}</button>
        ))}
      </nav>
      {tab === "house" && (
        <main className="grid">
          <div className="col">
            <FloorPlan house={house} snapshot={snapshot} selected={selected} onSelect={select}
              floor={floor} onFloorChange={setFloor} mode={mode} onModeChange={setMode} />
            <div className="row">
              <AlertsPanel alerts={snapshot?.alerts ?? []} house={house} now={snapshot?.ts ?? null} onSelect={select} />
              <ScenarioLab house={house} selected={room.id} faults={snapshot?.faults ?? {}} />
            </div>
          </div>
          {side}
        </main>
      )}
      {tab === "devices" && (
        <main className="grid">
          <DevicesView house={house} snapshot={snapshot} selected={device?.id ?? null} onSelect={selectDevice} />
          {device ? side : <section className="card muted">Pick a device to see its state, controls and network zone.</section>}
        </main>
      )}
      {tab === "network" && (
        <main className={device ? "grid" : ""}>
          <NetworkView house={house} snapshot={snapshot} onSelectDevice={selectDevice} />
          {device && side}
        </main>
      )}
      <footer className="muted">
        Simulated duplex (sensors, TRVs, {house.devices.length} smart devices, gas meter, router) → MQTT broker → digital twin
        (RC thermal model + state observer, device registry, network policy) → this dashboard. Commands flow back the same way.
      </footer>
    </div>
  );
}
