import { Profiler, useCallback, useEffect, useRef, useState } from "react";
import { setSpeed } from "./api";
import { AlertsPanel } from "./components/AlertsPanel";
import { DevicePanel } from "./components/DevicePanel";
import { DevicesView } from "./components/DevicesView";
import { GuidedTour } from "./components/GuidedTour";
import { Header } from "./components/Header";
import { Legend } from "./components/Legend";
import { NetworkView } from "./components/NetworkView";
import { RoomPanel } from "./components/RoomPanel";
import { ScenarioLab } from "./components/ScenarioLab";
import { StoryBar } from "./components/StoryBar";
import { WelcomeModal } from "./components/WelcomeModal";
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

const WELCOME_STORAGE_KEY = "dts_welcome_seen_v1";

function hasSeenWelcome(): boolean {
  try {
    return window.localStorage.getItem(WELCOME_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function markWelcomeSeen(): void {
  try {
    window.localStorage.setItem(WELCOME_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

const VIEWS: { id: FloorView; label: string; tip: string }[] = [
  { id: "ground", label: "Ground", tip: "Show ground floor rooms and devices (Shortcut: G)" },
  { id: "upper", label: "Upper", tip: "Show upper floor rooms and devices (Shortcut: U)" },
  { id: "exploded", label: "Both", tip: "Show both floors side-by-side in an exploded view (Shortcut: B)" },
];

const OVERLAYS: { id: Overlay; label: string; tip: string }[] = [
  { id: "model", label: "None", tip: "Natural floor finish with subtle room status glow only (Model view)" },
  { id: "temperature", label: "Temperature", tip: "Colour rooms by live air temperature (15°C cool to 27°C warm)" },
  { id: "humidity", label: "Humidity", tip: "Colour rooms by relative humidity (25% dry to 85% damp)" },
  { id: "power", label: "Power", tip: "Colour rooms by live electrical load in watts" },
  { id: "residual", label: "Heat loss", tip: "Heat the twin cannot explain — an open window or a faulty radiator shows up here" },
];

const ZONE_FILTERS: { id: ZoneFilter; label: string; tip: string; color?: string }[] = [
  { id: "all", label: "All", tip: "Show live network traffic across every zone" },
  { id: "main", label: "Home", tip: "Trusted personal devices on the Home network (VLAN)", color: ZONE_COLOR.main },
  { id: "iot", label: "IoT", tip: "Smart home sensors and appliances isolated on the IoT network", color: ZONE_COLOR.iot },
  { id: "cameras", label: "Cameras", tip: "Security cameras blocked from direct internet access", color: ZONE_COLOR.cameras },
  { id: "servers", label: "Servers", tip: "Local twin engine, MQTT broker and home automation servers", color: ZONE_COLOR.servers },
  { id: "infra", label: "Infrastructure", tip: "Router, firewall and core networking hardware", color: ZONE_COLOR.infra },
  { id: "guest", label: "Guests", tip: "Visitor Wi-Fi isolated from home devices and servers", color: ZONE_COLOR.guest },
  { id: "blocked", label: "Blocked only", tip: "Highlight only connections denied by the firewall", color: "#ef4444" },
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

function FloorIcon({ kind }: { kind: FloorView }) {
  if (kind === "ground") {
    return (
      <svg className="btn-icon" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M2 5.2L7 2.8L12 5.2L7 7.6Z" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" />
        <path d="M2 8.8L7 6.4L12 8.8L7 11.2Z" fill="currentColor" fillOpacity="0.88" />
      </svg>
    );
  }
  if (kind === "upper") {
    return (
      <svg className="btn-icon" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M2 5.2L7 2.8L12 5.2L7 7.6Z" fill="currentColor" fillOpacity="0.9" />
        <path d="M2 8.8L7 6.4L12 8.8L7 11.2Z" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1.2" />
      </svg>
    );
  }
  return (
    <svg className="btn-icon" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M2 4.8L7 2.4L12 4.8L7 7.2Z" fill="currentColor" fillOpacity="0.85" />
      <path d="M2 9.2L7 6.8L12 9.2L7 11.6Z" fill="currentColor" fillOpacity="0.55" />
    </svg>
  );
}

function LayersIcon() {
  return (
    <svg className="btn-icon" viewBox="0 0 14 14" aria-hidden="true">
      <path d="M1.5 7C3 4.4 5 3.3 7 3.3C9 3.3 11 4.4 12.5 7C11 9.6 9 10.7 7 10.7C5 10.7 3 9.6 1.5 7Z" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="7" cy="7" r="1.8" fill="currentColor" />
    </svg>
  );
}

export default function App() {
  const { house, snapshot, history, connected } = useTwin();
  const [mode, setMode] = useState<WorkMode>(modeFromHash);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [hasSelectedOnce, setHasSelectedOnce] = useState(false);
  const [view, setView] = useState<FloorView>("ground");
  const [overlay, setOverlay] = useState<Overlay>("model");
  const [layers, setLayers] = useState<Layers>(() => ({ devices: true, flows: modeFromHash() !== "home", labels: true }));
  const [allPins, setAllPins] = useState(false);
  const [zoneFilter, setZoneFilter] = useState<ZoneFilter>("all");
  const [drawer, setDrawer] = useState<DrawerView>(() => (modeFromHash() === "lab" ? { kind: "lab" } : null));
  const [prevDrawer, setPrevDrawer] = useState<DrawerPanel | null>(null);
  const [focusKey, setFocusKey] = useState(0);

  const [welcomeOpen, setWelcomeOpen] = useState<boolean>(() => !hasSeenWelcome());
  const [tourActive, setTourActive] = useState(false);
  const [openMenu, setOpenMenu] = useState<"speed" | "view" | null>(null);
  const [alertsOpen, setAlertsOpen] = useState(false);

  const lastSpeedRef = useRef(60);
  const viewWrapRef = useRef<HTMLDivElement>(null);
  const zoneChipsRef = useRef<HTMLDivElement>(null);
  const [zoneFade, setZoneFade] = useState({ left: false, right: false });

  useEffect(() => {
    if (mode !== "network") {
      setZoneFade((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const el = zoneChipsRef.current;
    if (!el) return;
    const update = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setZoneFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [mode, drawer]);

  useEffect(() => {
    if (snapshot?.speed && snapshot.speed > 0) {
      lastSpeedRef.current = snapshot.speed;
    }
  }, [snapshot?.speed]);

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

  useEffect(() => {
    if (openMenu !== "view") return;
    const onMouseDown = (e: MouseEvent) => {
      if (viewWrapRef.current && !viewWrapRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [openMenu]);

  const handleSelectSpeed = useCallback((speed: number) => {
    if (speed > 0) lastSpeedRef.current = speed;
    void setSpeed(speed);
  }, []);

  const handleTogglePause = useCallback(() => {
    const currentSpeed = snapshot?.speed ?? 60;
    if (currentSpeed === 0) {
      void setSpeed(lastSpeedRef.current || 60);
    } else {
      lastSpeedRef.current = currentSpeed;
      void setSpeed(0);
    }
  }, [snapshot?.speed]);

  const closeWelcome = useCallback(() => {
    markWelcomeSeen();
    setWelcomeOpen(false);
  }, []);

  const openHelp = useCallback(() => {
    setTourActive(false);
    setOpenMenu(null);
    setAlertsOpen(false);
    setWelcomeOpen(true);
  }, []);

  const startTour = useCallback(() => {
    markWelcomeSeen();
    setWelcomeOpen(false);
    setOpenMenu(null);
    setAlertsOpen(false);
    setDrawer(null);
    setSelected(null);
    setPrevDrawer(null);
    setTourActive(true);
  }, []);

  const changeView = useCallback((v: FloorView) => {
    setView(v);
    setSelected(null);
    setDrawer((cur) => (cur && (cur.kind === "room" || cur.kind === "device") ? null : cur));
    setPrevDrawer(null);
    setFocusKey((k) => k + 1);
  }, []);

  const switchMode = useCallback((next: WorkMode) => {
    setMode(next);
    setOpenMenu(null);
    // The mode is part of the URL (#network, #lab) so a view can be linked to directly.
    window.history.replaceState(null, "", next === "home" ? location.pathname + location.search : `#${next}`);
    setPrevDrawer(null);
    if (next === "home") {
      setLayers({ labels: true, devices: true, flows: false });
      setDrawer((cur) => (cur?.kind === "lab" || cur?.kind === "network" ? null : cur));
    } else if (next === "network") {
      setLayers((prev) => ({ ...prev, devices: true, flows: true }));
      setDrawer((cur) => (cur?.kind === "lab" ? null : cur));
    } else {
      setLayers((prev) => ({ ...prev, flows: true }));
      setDrawer({ kind: "lab" });
    }
  }, []);

  const closeDrawer = useCallback(() => {
    setDrawer((cur) => {
      if (cur && (cur.kind === "room" || cur.kind === "device")) {
        setSelected(null);
      }
      return null;
    });
    setPrevDrawer(null);
  }, []);

  // Global keyboard shortcuts (ignored while typing in inputs).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "Escape") {
        if (tourActive) {
          setTourActive(false);
        } else if (welcomeOpen) {
          closeWelcome();
        } else if (openMenu) {
          setOpenMenu(null);
        } else if (alertsOpen) {
          setAlertsOpen(false);
        } else if (drawer) {
          closeDrawer();
        }
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        if (welcomeOpen) {
          closeWelcome();
        } else {
          openHelp();
        }
        return;
      }

      if (welcomeOpen || tourActive) return;

      if (e.key === "1") {
        switchMode("home");
      } else if (e.key === "2") {
        switchMode("network");
      } else if (e.key === "3") {
        switchMode("lab");
      } else if (e.key === "g" || e.key === "G") {
        changeView("ground");
      } else if (e.key === "u" || e.key === "U") {
        changeView("upper");
      } else if (e.key === "b" || e.key === "B") {
        changeView("exploded");
      } else if (e.key === " ") {
        if (e.target instanceof HTMLElement && e.target.closest("button, a, [role='button']")) return;
        e.preventDefault();
        handleTogglePause();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    alertsOpen,
    changeView,
    closeDrawer,
    closeWelcome,
    drawer,
    handleTogglePause,
    openHelp,
    openMenu,
    switchMode,
    tourActive,
    welcomeOpen,
  ]);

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
      setHasSelectedOnce(true);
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

  const togglePanel = (kind: DrawerPanel) => {
    setPrevDrawer(null);
    setDrawer((cur) => (cur?.kind === kind ? null : { kind }));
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

  const layerItems: { key: keyof Layers; label: string; tip: string }[] = [
    { key: "labels", label: "Room labels", tip: "Show floating room names and temperatures" },
    { key: "devices", label: "Devices", tip: "Show smart device icons inside the house" },
    { key: "flows", label: "Network flows", tip: "Animate live network traffic lines between devices" },
  ];

  const activeLayerCount =
    (layers.labels ? 1 : 0) +
    (layers.devices ? 1 : 0) +
    (layers.flows ? 1 : 0) +
    (mode === "home" && allPins ? 1 : 0);

  const hasActiveStory = Boolean(
    snapshot && Object.values(snapshot.faults ?? {}).some((list) => list.length > 0)
  );

  const showEmptyHint = !hasActiveStory && !welcomeOpen && !tourActive;
  const emptyHintDismissed = hasSelectedOnce || selected !== null;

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
          drawerOpen={drawer !== null}
        />
      </Profiler>

      <div className="hud hud-top">
        <Header
          house={house}
          snapshot={snapshot}
          connected={connected}
          mode={mode}
          onMode={switchMode}
          onTogglePause={handleTogglePause}
          onSelectSpeed={handleSelectSpeed}
          speedMenuOpen={openMenu === "speed"}
          onSpeedMenuOpenChange={(open) => setOpenMenu(open ? "speed" : null)}
          onOpenHelp={openHelp}
        />
      </div>

      <div
        className={`hud hud-toolbar glass ${mode === "network" ? "mode-network" : ""}`}
        role="toolbar"
        aria-label="View controls"
        data-tour="toolbar-controls"
      >
        <div className="toolbar-group">
          <span className="toolbar-caption">Floor</span>
          <div className="segmented small" role="group" aria-label="Floor view">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                className={view === v.id ? "active" : ""}
                aria-pressed={view === v.id}
                title={v.tip}
                onClick={() => changeView(v.id)}
              >
                <FloorIcon kind={v.id} />
                <span>{v.label}</span>
              </button>
            ))}
          </div>
        </div>

        <span className="toolbar-sep" aria-hidden="true" />

        {mode === "network" ? (
          <>
            <div className="toolbar-group toolbar-group-zones">
              <span className="toolbar-caption">Show traffic for</span>
              <div className={`zone-chips-wrap ${zoneFade.left ? "fade-left" : ""} ${zoneFade.right ? "fade-right" : ""}`}>
                <div ref={zoneChipsRef} className="zone-chips" role="group" aria-label="Show traffic for network zone">
                  {ZONE_FILTERS.map((zf) => {
                    const active = zoneFilter === zf.id;
                    const dotColor = zf.id === "all" ? undefined : zf.color ?? ZONE_COLOR[zf.id as ZoneId];
                    return (
                      <button
                        key={zf.id}
                        type="button"
                        className={`zone-chip ${active ? "active" : ""} ${zf.id === "blocked" ? "blocked" : ""}`}
                        style={active && dotColor ? { borderColor: dotColor, color: "#fff" } : undefined}
                        aria-pressed={active}
                        title={zf.tip}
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
              </div>
            </div>

            <span className="toolbar-sep" aria-hidden="true" />

            <div className="toolbar-group">
              <span className="toolbar-caption">Security</span>
              <button
                type="button"
                className={`toolbar-btn ${drawer?.kind === "network" ? "active" : ""}`}
                aria-pressed={drawer?.kind === "network"}
                title="Open firewall zone matrix, security controls and broker access rules (Policy & ACL)"
                onClick={() => togglePanel("network")}
              >
                🛡 Firewall rules
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="toolbar-group">
              <span className="toolbar-caption">Colour rooms by</span>
              <div className="segmented small" role="group" aria-label="Colour rooms by">
                {OVERLAYS.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    className={overlay === o.id ? "active" : ""}
                    aria-pressed={overlay === o.id}
                    title={o.tip}
                    onClick={() => setOverlay(o.id)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <span className="toolbar-sep" aria-hidden="true" />

            <div className="toolbar-group view-menu-wrap" ref={viewWrapRef}>
              <span className="toolbar-caption">Show</span>
              <button
                type="button"
                className={`toolbar-btn view-trigger ${openMenu === "view" ? "active" : ""}`}
                aria-haspopup="true"
                aria-expanded={openMenu === "view"}
                title="Toggle room labels, device icons, network flows and pins"
                onClick={() => setOpenMenu((cur) => (cur === "view" ? null : "view"))}
              >
                <LayersIcon />
                <span>View</span>
                <span className="view-count" aria-hidden="true">{activeLayerCount}</span>
                <span className="speed-chevron" aria-hidden="true">▾</span>
              </button>

              {openMenu === "view" && (
                <div className="hud-popover view-popover glass" role="group" aria-label="Visible layers">
                  <div className="popover-head">Show in 3D view</div>
                  {layerItems.map(({ key, label, tip }) => (
                    <label key={key} className="popover-check" title={tip}>
                      <input
                        type="checkbox"
                        checked={layers[key]}
                        onChange={(e) => setLayers({ ...layers, [key]: e.target.checked })}
                      />
                      <span className="popover-check-text">
                        <span>{label}</span>
                        <span className="muted small">{tip}</span>
                      </span>
                    </label>
                  ))}
                  {mode === "home" && (
                    <label className="popover-check" title="Show pins for every device, including idle ones">
                      <input
                        type="checkbox"
                        checked={allPins}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setAllPins(next);
                          if (next && !layers.devices) setLayers({ ...layers, devices: true });
                        }}
                      />
                      <span className="popover-check-text">
                        <span>All device pins</span>
                        <span className="muted small">Include idle devices on the floor plan</span>
                      </span>
                    </label>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        <span className="toolbar-sep" aria-hidden="true" />

        <div className="toolbar-group toolbar-group-action">
          <span className="toolbar-caption" aria-hidden="true">&nbsp;</span>
          <button
            type="button"
            className="ghost toolbar-reset"
            onClick={() => select(null)}
            title="Reset camera to the full house overview and clear selection"
          >
            ⟲ Reset view
          </button>
        </div>
      </div>

      <div className="hud hud-bottom">
        <div className="hud-bottom-left">
          <Legend mode={mode} overlay={overlay} />
          <AlertsPanel
            alerts={snapshot?.alerts ?? []}
            threats={snapshot?.security?.active ?? []}
            house={house}
            now={snapshot?.ts ?? null}
            open={alertsOpen}
            onOpenChange={setAlertsOpen}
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

          {showEmptyHint && (
            <div
              className={`empty-hint glass ${emptyHintDismissed ? "is-hidden" : ""}`}
              role="status"
              aria-hidden={emptyHintDismissed}
            >
              Click a room or device to see its live data
            </div>
          )}

          <div className="hud-dock glass" aria-label="Workspace panels">
            {mode === "lab" && (
              <button
                type="button"
                className={drawer?.kind === "lab" ? "active" : ""}
                onClick={() => togglePanel("lab")}
                title="Open Scenario Lab to start physical faults or cyber attacks"
              >
                🧪 Scenario Lab
              </button>
            )}
            {(mode === "network" || mode === "lab") && (
              <button
                type="button"
                className={drawer?.kind === "network" ? "active" : ""}
                onClick={() => togglePanel("network")}
                title="Open firewall rules, network zones and security log"
              >
                🛡 Network details
              </button>
            )}
            <button
              type="button"
              className={drawer?.kind === "devices" ? "active" : ""}
              onClick={() => togglePanel("devices")}
              title="Browse and control every smart home device"
            >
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
            <button
              type="button"
              className="drawer-close"
              onClick={closeDrawer}
              aria-label="Close drawer"
              title="Close panel (Esc)"
            >
              ✕
            </button>
          </div>

          <div className="drawer-body">
            {drawer.kind === "room" && room && (
              <RoomPanel
                spec={room}
                live={snapshot?.rooms[room.id]}
                points={history[room.id] ?? []}
                alerts={snapshot?.alerts ?? []}
                now={snapshot?.ts ?? null}
              />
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

      <WelcomeModal
        open={welcomeOpen}
        activeMode={mode}
        onClose={closeWelcome}
        onStartTour={startTour}
        onSelectMode={switchMode}
      />

      <GuidedTour active={tourActive} onClose={() => setTourActive(false)} />
    </div>
  );
}
