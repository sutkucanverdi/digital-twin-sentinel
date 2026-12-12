import { type ReactNode, useCallback, useState } from "react";

const STORAGE_PREFIX = "dts_panel_sections_v1_";

function readSectionState(panelType: string, defaults: Record<string, boolean>): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${panelType}`);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const merged: Record<string, boolean> = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (typeof parsed[key] === "boolean") merged[key] = parsed[key];
    }
    return merged;
  } catch {
    return { ...defaults };
  }
}

/** Remember which collapsible sections are open per panel type in localStorage. */
export function usePanelSections<T extends Record<string, boolean>>(
  panelType: string,
  defaults: T,
): [T, (key: keyof T) => void, (key: keyof T, open: boolean) => void] {
  const [state, setState] = useState<T>(() => readSectionState(panelType, defaults) as T);

  const persist = useCallback((next: T) => {
    try {
      window.localStorage.setItem(`${STORAGE_PREFIX}${panelType}`, JSON.stringify(next));
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
  }, [panelType]);

  const toggle = useCallback((key: keyof T) => {
    setState((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      persist(next);
      return next;
    });
  }, [persist]);

  const setOpen = useCallback((key: keyof T, open: boolean) => {
    setState((prev) => {
      if (prev[key] === open) return prev;
      const next = { ...prev, [key]: open };
      persist(next);
      return next;
    });
  }, [persist]);

  return [state, toggle, setOpen];
}

export function CollapsibleSection({
  title,
  open,
  onToggle,
  badge,
  badgeTone,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  badge?: string;
  badgeTone?: "ok" | "warning" | "alert" | "neutral";
  children: ReactNode;
}) {
  return (
    <section className={`collapsible ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="collapsible-trigger"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="collapsible-left">
          <span className="collapsible-chevron" aria-hidden="true">▸</span>
          <span className="collapsible-title">{title}</span>
        </span>
        {badge && (
          <span className={`pill collapsible-badge ${badgeTone && badgeTone !== "neutral" ? badgeTone : ""}`}>
            {badge}
          </span>
        )}
      </button>
      {open && <div className="collapsible-body">{children}</div>}
    </section>
  );
}

export type SummaryTone = "ok" | "active" | "warning" | "alert" | "offline";

export function SummaryBanner({
  tone,
  icon,
  text,
  subtext,
}: {
  tone: SummaryTone;
  icon: string;
  text: string;
  subtext?: string;
}) {
  return (
    <div className={`summary-banner tone-${tone}`} role="status">
      <span className="summary-banner-icon" aria-hidden="true">{icon}</span>
      <div className="summary-banner-body">
        <p className="summary-banner-text">{text}</p>
        {subtext && <p className="summary-banner-sub">{subtext}</p>}
      </div>
    </div>
  );
}
