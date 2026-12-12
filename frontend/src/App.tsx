import { Profiler, useEffect, useState } from "react";
import { AlertsPanel } from "./components/AlertsPanel";
import { DevicePanel } from "./components/DevicePanel";
import { DevicesView } from "./components/DevicesView";
import { Header } from "./components/Header";
import { Legend } from "./components/Legend";
import { NetworkView } from "./components/NetworkView";
import { RoomPanel } from "./components/RoomPanel";
import { ScenarioLab } from "./components/ScenarioLab";
import { StoryBar } from "./components/StoryBar";
import { ZONE_COLOR } from "./devices";
import { type FloorView, House3D, type Layers, type Overlay } from "./three/House3D";
import { recordCommit } from "./three/PerfProbe";
import { deviceFloor } from "./three/placement";
import type { Selection, WorkMode, ZoneFilter, ZoneId } from "./types";
import { useTwin } from "./useTwin";

type DrawerPanel = "devices" | "network" | "lab";
type DrawerView =
  | { kind: "room"; id: string }
  | { kind: "device"; id: string }
  | { kind: DrawerPanel }
  | null;

const VIEWS: { id: FloorView; label: string }[] = [
  { id: "ground", label: "Ground" },
  { id: "upper", label: "Upper" },
  { id: "exploded", label: "Both floors" },
];

const OVERLAYS: { id: Overlay; label: string }[] = [
  { id: "model", label: "Model" },
  { id: "temperature", label: "Temperature" },
  { id: "humidity", label: "Humidity" },
  { id: "power", label: "Power" },
  { id: "residual", label: "Heat loss" },
];

const ZONE_FILTERS: { id: ZoneFilter; label: string; color?: string }[] = [
  { id: "all", label: "All" },
  { id: "main", label: "Home", color: ZONE_COLOR.main },
  { id: "iot", label: "IoT", color: ZONE_COLOR.iot },
  { id: "cameras", label: "Cameras", color: ZONE_COLOR.cameras },
  { id: "servers", label: "Servers", color: ZONE_COLOR.servers },
  { id: "infra", label: "Infrastructure", color: ZONE_COLOR.infra },
  { id: "guest", label: "Guests", color: ZONE_COLOR.guest },
  { id: "blocked", label: "Blocked only", color: "#ef4444" },
];

const MODE_LABEL: Record<WorkMode, string> = {
  home: "Smart Home",
  network: "Network & Security",
  lab: "Scenario Lab",
};

const PANEL_LABEL: Record<DrawerPanel, string> = {
  devices: "Devices",
  network: "Network & Security",
  lab: "Scenario Lab",
};

/** The work mode can be linked to directly: #network or #lab. */
function modeFromHash(): WorkMode {
  const h = location.hash.slice(1);
  return h === "network" || h === "lab" ? h : "home";
}

export default function App() {
  const { house, snapshot, history, connected } = useTwin();
  const [mode, setMode] = useState<WorkMode>(modeFromHash);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [view, setView] = useState<FloorView>("ground");
  const [overlay, setOverlay] = useState<Overlay>("model");
  const [layers, setLayers] = useState<Layers>(() => ({ devices: true, flows: modeFromHash() !== "home", labels: true }));
  const [allPins, setAllPins] = useState(false);
  const [zoneFilter, setZoneFilter] = useState<ZoneFilter>("all");
  const [drawer, setDrawer] = useState<DrawerView>(() => (modeFromHash() === "lab" ? { kind: "lab" } : null));
  const [prevDrawer, setPrevDrawer] = useState<DrawerPanel | null>(null);
  const [focusKey, setFocusKey] = useState(0);

  useEffect(() => {
    const onHash = () => {
      const m = modeFromHash();
      setMode(m);
      setLayers((prev) => ({ ...prev, devices: true, flows: m !== "home" }));
      setDrawer(m === "lab" ? { kind: "lab" } : null);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  if (!house) {
    return <div className="loading">{connected ? "Loading twin…" : "Connecting to the twin service on :8000…"}</div>;
  }

  const floorOf = (s: Selection) =>
    s.type === "room"
      ? house.rooms.find((r) => r.id === s.id)?.floor
      : (() => {
        const d = house.devices.find((x) => x.id === s.id);
        return d ? deviceFloor(d, house) : undefined;
      })();

  const select = (s: Selection | null, from?: DrawerPanel) => {
    setSelected(s);
    if (s) {
      const f = floorOf(s);
      if (f === 1 && view === "ground") setView("upper");
      if (f === 0 && view === "upper") setView("ground");
      setPrevDrawer(from ?? null);
      setDrawer(s.type === "room" ? { kind: "room", id: s.id } : { kind: "device", id: s.id });
    } else if (drawer && (drawer.kind === "room" || drawer.kind === "device")) {
      setDrawer(null);
      setPrevDrawer(null);
    }
    setFocusKey((k) => k + 1);
  };

  const changeView = (v: FloorView) => {
    setView(v);
    setSelected(null);
    if (drawer && (drawer.kind === "room" || drawer.kind === "device")) {
      setDrawer(null);
      setPrevDrawer(null);
    }
    setFocusKey((k) => k + 1);
  };

  const switchMode = (next: WorkMode) => {
    setMode(next);
    // The mode is part of the URL (#network, #lab) so a view can be linked to directly.
    window.history.replaceState(null, "", next === "home" ? location.pathname + location.search : `#${next}`);
    setPrevDrawer(null);
    if (next === "home") {
      setLayers({ labels: true, devices: true, flows: false });
      if (drawer?.kind === "lab" || drawer?.kind === "network") setDrawer(null);
    } else if (next === "network") {
      setLayers((prev) => ({ ...prev, devices: true, flows: true }));
      if (drawer?.kind === "lab") setDrawer(null);
    } else {
      setLayers((prev) => ({ ...prev, flows: true }));
      setDrawer({ kind: "lab" });
    }
  };


  const togglePanel = (kind: DrawerPanel) => {
    setPrevDrawer(null);
    setDrawer((cur) => (cur?.kind === kind ? null : { kind }));
  };

  const closeDrawer = () => {
    if (drawer && (drawer.kind === "room" || drawer.kind === "device")) {
      setSelected(null);
    }
    setDrawer(null);
    setPrevDrawer(null);
  };

  const room = drawer?.kind === "room" ? house.rooms.find((r) => r.id === drawer.id) : undefined;
  const device = drawer?.kind === "device" ? house.devices.find((d) => d.id === drawer.id) : undefined;
  const labRoom = selected?.type === "room" ? selected.id : "living";

  const drawerTitle = (() => {
    if (!drawer) return "";
    if (drawer.kind === "room") return room?.name ?? drawer.id;
    if (drawer.kind === "device") return device?.name ?? drawer.id;
    return PANEL_LABEL[drawer.kind];
  })();

  const layerItems: { key: keyof Layers; label: string }[] = [
    { key: "labels", label: "Labels" },
    { key: "devices", label: "Devices" },
    { key: "flows", label: "Flows" },
  ];

  return (
    <div className={`stage ${drawer ? "drawer-open" : ""}`}>
      <Profiler id="house3d" onRender={recordCommit}>
      <House3D
        house={house}
        snapshot={snapshot}
        selected={selected}
        onSelect={(s) => select(s)}
        view={view}
        overlay={overlay}
        layers={layers}
        focusKey={focusKey}
        zoneFilter={zoneFilter}
        mode={mode}
        allPins={allPins}
      />
      </Profiler>

      <div className="hud hud-top">
        <Header house={house} snapshot={snapshot} connected={connected} mode={mode} onMode={switchMode} />
      </div>

      <div className="hud hud-toolbar glass">
        <div className="segmented small" aria-label="Floor view">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" className={view === v.id ? "active" : ""} onClick={() => changeView(v.id)}>
              {v.label}
            </button>
          ))}
        </div>

        {mode === "network" ? (
          <>
            <div className="zone-chips" role="group" aria-label="Zone filter">
              {ZONE_FILTERS.map((zf) => {
                const active = zoneFilter === zf.id;
                const dotColor = zf.id === "all" ? undefined : zf.color ?? ZONE_COLOR[zf.id as ZoneId];
                return (
                  <button
                    key={zf.id}
                    type="button"
                    className={`zone-chip ${active ? "active" : ""} ${zf.id === "blocked" ? "blocked" : ""}`}
                    style={active && dotColor ? { borderColor: dotColor, color: "#fff" } : undefined}
                    onClick={() => {
                      setZoneFilter(zf.id);
                      if (zf.id === "blocked" && view === "upper") setView("ground");
                    }}
                  >
                    {dotColor && <span className="zone-chip-dot" style={{ background: dotColor }} />}
                    {zf.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className={`toolbar-btn ${drawer?.kind === "network" ? "active" : ""}`}
              onClick={() => togglePanel("network")}
            >
              Policy &amp; ACL
            </button>
          </>
        ) : (
          <>
            <div className="segmented small" aria-label="Floor overlay">
              {OVERLAYS.map((o) => (
                <button key={o.id} type="button" className={overlay === o.id ? "active" : ""} onClick={() => setOverlay(o.id)}>
                  {o.label}
                </button>
              ))}
            </div>
            <div className="layer-toggles" aria-label="Visible layers">
              {layerItems.map(({ key, label }) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={layers[key]}
                    onChange={(e) => setLayers({ ...layers, [key]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
              {mode === "home" && (
                <label title="Show all device pins, including idle devices">
                  <input
                    type="checkbox"
                    checked={allPins}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAllPins(next);
                      if (next && !layers.devices) setLayers({ ...layers, devices: true });
                    }}
                  />
                  All pins
                </label>
              )}
            </div>
          </>
        )}

        <button type="button" className="ghost small" onClick={() => select(null)} title="Reset camera to overview">
          ⟲ Overview
        </button>
      </div>

      <div className="hud hud-bottom">
        <div className="hud-bottom-left">
          <Legend mode={mode} overlay={overlay} />
          <AlertsPanel
            alerts={snapshot?.alerts ?? []}
            threats={snapshot?.security?.active ?? []}
            house={house}
            now={snapshot?.ts ?? null}
            onSelect={(s) => select(s)}
          />
        </div>

        <div className="hud-bottom-center">
          <StoryBar
            house={house}
            snapshot={snapshot}
            onInspect={(s) => select(s)}
            onOpenNetwork={() => {
              setPrevDrawer(null);
              setDrawer({ kind: "network" });
            }}
          />

          <div className="hud-dock glass" aria-label="Workspace panels">
            {mode === "lab" && (
              <button type="button" className={drawer?.kind === "lab" ? "active" : ""} onClick={() => togglePanel("lab")}>
                🧪 Scenario Lab
              </button>
            )}
            {(mode === "network" || mode === "lab") && (
              <button type="button" className={drawer?.kind === "network" ? "active" : ""} onClick={() => togglePanel("network")}>
                🛡 Network details
              </button>
            )}
            <button type="button" className={drawer?.kind === "devices" ? "active" : ""} onClick={() => togglePanel("devices")}>
              📋 Devices <span className="muted">{house.devices.length}</span>
            </button>
          </div>
        </div>
      </div>

      {drawer && (
        <aside className="hud hud-drawer glass" key={`${drawer.kind}-${"id" in drawer ? drawer.id : ""}`}>
          <div className="drawer-head">
            <div className="drawer-crumb">
              {prevDrawer ? (
                <>
                  <button
                    type="button"
                    className="crumb-back"
                    onClick={() => {
                      setDrawer({ kind: prevDrawer });
                      setPrevDrawer(null);
                    }}
                  >
                    ← {PANEL_LABEL[prevDrawer]}
                  </button>
                  <span className="muted" aria-hidden="true">/</span>
                </>
              ) : MODE_LABEL[mode] !== drawerTitle ? (
                <>
                  <span className="muted">{MODE_LABEL[mode]}</span>
                  <span className="muted" aria-hidden="true">/</span>
                </>
              ) : null}
              <b className="drawer-title">{drawerTitle}</b>
            </div>
            <button type="button" className="drawer-close" onClick={closeDrawer} aria-label="Close drawer">
              ✕
            </button>
          </div>

          <div className="drawer-body">
            {drawer.kind === "room" && room && (
              <RoomPanel spec={room} live={snapshot?.rooms[room.id]} points={history[room.id] ?? []} />
            )}
            {drawer.kind === "device" && device && (
              <DevicePanel spec={device} house={house} snapshot={snapshot} />
            )}
            {drawer.kind === "devices" && (
              <DevicesView
                house={house}
                snapshot={snapshot}
                selected={selected?.type === "device" ? selected.id : null}
                onSelect={(id) => select({ type: "device", id }, "devices")}
              />
            )}
            {drawer.kind === "network" && (
              <NetworkView
                house={house}
                snapshot={snapshot}
                onSelectDevice={(id) => select({ type: "device", id }, "network")}
              />
            )}
            {drawer.kind === "lab" && (
              <ScenarioLab
                house={house}
                selected={labRoom}
                faults={snapshot?.faults ?? {}}
                onStarted={(target) => select(target, "lab")}
              />
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
