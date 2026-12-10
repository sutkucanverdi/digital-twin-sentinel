import { useState } from "react";
import { AlertsPanel } from "./components/AlertsPanel";
import { type ColorMode, FloorPlan } from "./components/FloorPlan";
import { Header } from "./components/Header";
import { RoomPanel } from "./components/RoomPanel";
import { ScenarioLab } from "./components/ScenarioLab";
import { useTwin } from "./useTwin";

export default function App() {
  const { house, snapshot, history, connected } = useTwin();
  const [selected, setSelected] = useState("living");
  const [mode, setMode] = useState<ColorMode>("temperature");

  if (!house) {
    return <div className="loading">{connected ? "Loading twin…" : "Connecting to the twin service on :8000…"}</div>;
  }
  const spec = house.rooms.find((r) => r.id === selected) ?? house.rooms[0];

  return (
    <div className="app">
      <Header house={house} snapshot={snapshot} connected={connected} />
      <main className="grid">
        <div className="col">
          <FloorPlan house={house} snapshot={snapshot} selected={spec.id} onSelect={setSelected} mode={mode} onModeChange={setMode} />
          <div className="row">
            <AlertsPanel alerts={snapshot?.alerts ?? []} house={house} now={snapshot?.ts ?? null} onSelect={setSelected} />
            <ScenarioLab house={house} selected={spec.id} faults={snapshot?.faults ?? {}} />
          </div>
        </div>
        <RoomPanel spec={spec} live={snapshot?.rooms[spec.id]} points={history[spec.id] ?? []} />
      </main>
      <footer className="muted">
        Simulated flat (sensors, TRVs, gas meter) → MQTT broker → digital twin (RC thermal model + state observer) → this dashboard. Commands flow back the same way.
      </footer>
    </div>
  );
}
