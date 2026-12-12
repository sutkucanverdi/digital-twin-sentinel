import { useEffect, useRef } from "react";
import type { WorkMode } from "../types";

const MODE_CARDS: { id: WorkMode; icon: string; title: string; summary: string }[] = [
  {
    id: "home",
    icon: "🏠",
    title: "Smart Home",
    summary: "Explore rooms, comfort and energy, and control heating or smart devices.",
  },
  {
    id: "network",
    icon: "🛡",
    title: "Network & Security",
    summary: "Watch live traffic across isolated zones, firewall blocks and alerts.",
  },
  {
    id: "lab",
    icon: "🧪",
    title: "Scenario Lab",
    summary: "Inject physical faults or simulated cyber attacks and watch the twin react.",
  },
];

const QUICK_HINTS = [
  "Click a room or a device",
  "Switch on Network flows to see network traffic",
  "Run an attack in the Scenario Lab",
];

const SHORTCUTS: { keys: string; label: string }[] = [
  { keys: "1 / 2 / 3", label: "Switch modes" },
  { keys: "G / U / B", label: "Ground / Upper / Both" },
  { keys: "Space", label: "Pause / resume" },
  { keys: "Esc", label: "Close panel" },
  { keys: "?", label: "Open this guide" },
];

export function WelcomeModal({
  open,
  activeMode,
  onClose,
  onStartTour,
  onSelectMode,
}: {
  open: boolean;
  activeMode: WorkMode;
  onClose: () => void;
  onStartTour: () => void;
  onSelectMode: (mode: WorkMode) => void;
}) {
  const startBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    startBtnRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="welcome-card glass"
        role="dialog"
        aria-modal="true"
        aria-labelledby="welcome-title"
      >
        <div className="welcome-head">
          <div className="welcome-brand">
            <span className="logo" aria-hidden="true">⌂</span>
            <div>
              <h2 id="welcome-title">Welcome to Digital Twin Sentinel</h2>
              <p className="welcome-lead">
                A live digital twin of a smart home: a simulated house, its network and its security, mirrored and checked in real time.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="drawer-close"
            onClick={onClose}
            aria-label="Close welcome guide"
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>

        <div className="welcome-section">
          <span className="label">Choose a workspace</span>
          <div className="welcome-modes">
            {MODE_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                className={`welcome-mode-card ${activeMode === card.id ? "active" : ""}`}
                onClick={() => {
                  onSelectMode(card.id);
                  onClose();
                }}
              >
                <span className="welcome-mode-icon" aria-hidden="true">{card.icon}</span>
                <b>{card.title}</b>
                <span className="welcome-mode-desc">{card.summary}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="welcome-section">
          <span className="label">Try this first</span>
          <ul className="welcome-hints">
            {QUICK_HINTS.map((hint) => (
              <li key={hint}>
                <span className="welcome-hint-dot" aria-hidden="true">→</span>
                <span>{hint}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="welcome-section welcome-shortcuts">
          <span className="label">Keyboard shortcuts</span>
          <div className="shortcut-grid">
            {SHORTCUTS.map((s) => (
              <div key={s.keys} className="shortcut-item">
                <kbd>{s.keys}</kbd>
                <span>{s.label}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="welcome-actions">
          <button
            type="button"
            onClick={onStartTour}
            title="Take a quick 5-step guided tour of the interface"
          >
            Show me around
          </button>
          <button
            ref={startBtnRef}
            type="button"
            className="primary"
            onClick={onClose}
          >
            Start exploring
          </button>
        </div>
      </section>
    </div>
  );
}
