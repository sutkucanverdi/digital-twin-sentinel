import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

interface TourStep {
  id: string;
  target: string | "center";
  title: string;
  body: string;
  prefer: "bottom" | "top";
}

const TOUR_STEPS: TourStep[] = [
  {
    id: "modes",
    target: '[data-tour="mode-switcher"]',
    title: "Switch workspace modes",
    body: "Move between Smart Home comfort and devices, Network & Security traffic, and the Scenario Lab to test faults and attacks.",
    prefer: "bottom",
  },
  {
    id: "toolbar",
    target: '[data-tour="toolbar-controls"]',
    title: "Floors, overlays & view layers",
    body: "Switch floors, colour rooms by temperature, power or heat loss, and open View to toggle labels, devices or network flows.",
    prefer: "bottom",
  },
  {
    id: "scene",
    target: "center",
    title: "Explore the 3D house",
    body: "Drag to rotate, scroll to zoom, and click any room or device pin to inspect live readings and controls.",
    prefer: "bottom",
  },
  {
    id: "status",
    target: '[data-tour="status-badge"]',
    title: "System health & alerts",
    body: "Check at a glance whether everything is normal. Click this badge anytime to open active anomalies and security threats.",
    prefer: "top",
  },
  {
    id: "speed",
    target: '[data-tour="speed-control"]',
    title: "Control simulated time",
    body: "Pause the house or speed up time to watch temperatures, energy usage, and fault detection unfold quickly.",
    prefer: "bottom",
  },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const CARD_MAX_W = 316;
const EDGE_MARGIN = 12;
const GAP = 14;

function measureTarget(target: TourStep["target"]): Rect {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (target === "center") {
    const w = Math.min(260, Math.round(vw * 0.28));
    const h = Math.min(168, Math.round(vh * 0.24));
    return {
      left: Math.round((vw - w) / 2),
      top: Math.round((vh - h) / 2) - 8,
      width: w,
      height: h,
    };
  }
  const el = document.querySelector(target);
  if (!el) {
    return {
      left: Math.round(vw / 2 - 100),
      top: Math.round(vh / 2 - 40),
      width: 200,
      height: 80,
    };
  }
  const r = el.getBoundingClientRect();
  return {
    top: Math.max(4, r.top - PAD),
    left: Math.max(4, r.left - PAD),
    width: r.width + PAD * 2,
    height: r.height + PAD * 2,
  };
}

export function GuidedTour({
  active,
  onClose,
}: {
  active: boolean;
  onClose: () => void;
}) {
  const [stepIdx, setStepIdx] = useState(0);
  const [targetRect, setTargetRect] = useState<Rect | null>(null);
  const [cardSize, setCardSize] = useState({ w: CARD_MAX_W, h: 176 });
  const cardRef = useRef<HTMLDivElement>(null);
  const nextBtnRef = useRef<HTMLButtonElement>(null);

  const step = TOUR_STEPS[stepIdx] ?? TOUR_STEPS[0];

  useEffect(() => {
    if (active) setStepIdx(0);
  }, [active]);

  const recalc = useCallback(() => {
    if (!active) return;
    setTargetRect(measureTarget(step.target));
    if (cardRef.current) {
      const cr = cardRef.current.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) {
        setCardSize({ w: cr.width, h: cr.height });
      }
    }
  }, [active, step.target]);

  useLayoutEffect(() => {
    if (!active) return;
    recalc();
    const onResize = () => recalc();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [active, recalc, stepIdx]);

  useEffect(() => {
    if (!active) return;
    nextBtnRef.current?.focus();
  }, [active, stepIdx]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setStepIdx((i) => (i + 1 < TOUR_STEPS.length ? i + 1 : i));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setStepIdx((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  if (!active || !targetRect) return null;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cw = Math.min(cardSize.w || CARD_MAX_W, vw - EDGE_MARGIN * 2);
  const ch = cardSize.h || 176;

  // Choose vertical side: prefer step.prefer, flip if it wouldn't fit.
  const spaceBelow = vh - (targetRect.top + targetRect.height) - EDGE_MARGIN;
  const spaceAbove = targetRect.top - EDGE_MARGIN;
  const placeTop = step.prefer === "top"
    ? spaceAbove >= ch + GAP || spaceAbove > spaceBelow
    : spaceBelow < ch + GAP && spaceAbove > spaceBelow;

  const rawTop = placeTop
    ? targetRect.top - ch - GAP
    : targetRect.top + targetRect.height + GAP;
  const cardTop = Math.max(EDGE_MARGIN, Math.min(vh - ch - EDGE_MARGIN, rawTop));

  const targetCenterX = targetRect.left + targetRect.width / 2;
  const rawLeft = targetCenterX - cw / 2;
  const cardLeft = Math.max(EDGE_MARGIN, Math.min(vw - cw - EDGE_MARGIN, rawLeft));

  const arrowLeft = Math.max(18, Math.min(cw - 18, targetCenterX - cardLeft));
  const isLast = stepIdx === TOUR_STEPS.length - 1;

  return (
    <div className="tour-layer" aria-live="polite">
      <div
        className="tour-click-catcher"
        onMouseDown={onClose}
        aria-hidden="true"
      />
      <div
        className={`tour-spotlight ${step.target === "center" ? "is-center" : ""}`}
        style={{
          top: targetRect.top,
          left: targetRect.left,
          width: targetRect.width,
          height: targetRect.height,
        }}
        aria-hidden="true"
      />

      <div
        ref={cardRef}
        className={`tour-callout glass ${placeTop ? "from-top" : "from-bottom"}`}
        role="dialog"
        aria-modal="false"
        aria-label={`Guided tour: ${step.title}`}
        style={{
          top: cardTop,
          left: cardLeft,
          width: Math.min(CARD_MAX_W, vw - EDGE_MARGIN * 2),
        }}
      >
        <span
          className={`tour-arrow ${placeTop ? "bottom" : "top"}`}
          style={{ left: arrowLeft }}
          aria-hidden="true"
        />

        <div className="tour-head">
          <span className="tour-step-count">
            Step {stepIdx + 1} of {TOUR_STEPS.length}
          </span>
          <button
            type="button"
            className="ghost tour-skip"
            onClick={onClose}
          >
            Skip
          </button>
        </div>

        <h3 className="tour-title">{step.title}</h3>
        <p className="tour-body">{step.body}</p>

        <div className="tour-foot">
          <div className="tour-dots" role="tablist" aria-label="Tour steps">
            {TOUR_STEPS.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={idx === stepIdx}
                aria-label={`Step ${idx + 1}: ${s.title}`}
                className={`tour-dot ${idx === stepIdx ? "active" : ""}`}
                onClick={() => setStepIdx(idx)}
              />
            ))}
          </div>

          <div className="tour-nav">
            <button
              type="button"
              disabled={stepIdx === 0}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              Back
            </button>
            <button
              ref={nextBtnRef}
              type="button"
              className="primary"
              onClick={() => (isLast ? onClose() : setStepIdx((i) => i + 1))}
            >
              {isLast ? "Done" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
