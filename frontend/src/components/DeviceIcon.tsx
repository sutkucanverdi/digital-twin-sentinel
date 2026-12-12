import { memo } from "react";

/** Crisp, uniform 16x16 SVG icon for each device kind (high contrast on light & dark scenes). */
export const DeviceIcon = memo(function DeviceIcon({ kind, size = 15 }: { kind: string; size?: number }) {
  const p = {
    width: size,
    height: size,
    viewBox: "0 0 18 18",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.65,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: "dev-svg-icon",
  };

  switch (kind) {
    case "router":
      return (
        <svg {...p}>
          <rect x="2.5" y="10.5" width="13" height="4.5" rx="1.4" />
          <path d="M5.5 10.5V7.5M12.5 10.5V7.5" />
          <path d="M5.2 5.4a5.2 5.2 0 0 1 7.6 0M7.1 7.3a2.6 2.6 0 0 1 3.8 0" />
          <circle cx="5.5" cy="12.75" r="0.6" fill="currentColor" stroke="none" />
          <circle cx="8" cy="12.75" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "access_point":
      return (
        <svg {...p}>
          <circle cx="9" cy="13.5" r="1.3" fill="currentColor" stroke="none" />
          <path d="M5.8 10.6a4.5 4.5 0 0 1 6.4 0" />
          <path d="M3.2 8a8.2 8.2 0 0 1 11.6 0" />
          <path d="M7.5 12.1a2.1 2.1 0 0 1 3 0" />
        </svg>
      );
    case "hub":
      return (
        <svg {...p}>
          <circle cx="9" cy="9" r="2.6" />
          <path d="M9 2.5v3.5M9 12v3.5M2.5 9H6M12 9h3.5M4.4 4.4l2.4 2.4M11.2 11.2l2.4 2.4M13.6 4.4l-2.4 2.4M6.8 11.2l-2.4 2.4" />
        </svg>
      );
    case "nas":
      return (
        <svg {...p}>
          <rect x="3" y="2.8" width="12" height="5.2" rx="1.3" />
          <rect x="3" y="10" width="12" height="5.2" rx="1.3" />
          <circle cx="5.6" cy="5.4" r="0.7" fill="currentColor" stroke="none" />
          <circle cx="5.6" cy="12.6" r="0.7" fill="currentColor" stroke="none" />
          <path d="M8.5 5.4h4M8.5 12.6h4" />
        </svg>
      );
    case "ai_server":
      return (
        <svg {...p}>
          <rect x="4.5" y="4.5" width="9" height="9" rx="1.8" />
          <rect x="7.2" y="7.2" width="3.6" height="3.6" rx="0.6" fill="currentColor" stroke="none" />
          <path d="M7 2.2v2.3M11 2.2v2.3M7 13.5v2.3M11 13.5v2.3M2.2 7h2.3M2.2 11h2.3M13.5 7h2.3M13.5 11h2.3" />
        </svg>
      );
    case "ev_charger":
      return (
        <svg {...p}>
          <path d="M10.2 2.4L5.2 9.8h4.2l-1.6 5.8 5-7.4H8.6l1.6-5.8Z" fill="currentColor" stroke="currentColor" strokeWidth="1.1" />
        </svg>
      );
    case "garage_door":
      return (
        <svg {...p}>
          <path d="M2.5 7.5L9 3l6.5 4.5V15H2.5V7.5Z" />
          <path d="M5.2 15v-5.2h7.6V15M5.2 12.3h7.6" />
        </svg>
      );
    case "smoke":
      return (
        <svg {...p}>
          <circle cx="9" cy="9" r="6" />
          <circle cx="9" cy="9" r="2.2" />
          <path d="M9 5v1.3M9 11.7V13M5 9h1.3M11.7 9H13" />
        </svg>
      );
    case "camera":
      return (
        <svg {...p}>
          <rect x="2.5" y="5.5" width="8.8" height="7" rx="1.6" />
          <path d="M11.3 8.1l4.2-2.2v6.2l-4.2-2.2" />
          <circle cx="6.2" cy="9" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "coffee_maker":
      return (
        <svg {...p}>
          <path d="M3.5 7.2h8.2v4.6a3.2 3.2 0 0 1-3.2 3.2H6.7a3.2 3.2 0 0 1-3.2-3.2V7.2Z" />
          <path d="M11.7 8.2h1.6a2 2 0 0 1 0 4h-1.6" />
          <path d="M5.8 4.8c0-1 .8-1.4.8-2.2M8.8 4.8c0-1 .8-1.4.8-2.2" />
        </svg>
      );
    case "fridge":
      return (
        <svg {...p}>
          <rect x="4.5" y="2.4" width="9" height="13.2" rx="1.4" />
          <path d="M4.5 7.8h9M7 4.8v1.2M7 10v2.4" />
        </svg>
      );
    case "dishwasher":
      return (
        <svg {...p}>
          <rect x="3" y="3" width="12" height="12" rx="1.5" />
          <path d="M3 6.2h12" />
          <circle cx="9" cy="10.8" r="2.3" />
          <circle cx="5.5" cy="4.6" r="0.6" fill="currentColor" stroke="none" />
          <circle cx="7.8" cy="4.6" r="0.6" fill="currentColor" stroke="none" />
        </svg>
      );
    case "cooktop":
      return (
        <svg {...p}>
          <rect x="2.8" y="3.5" width="12.4" height="11" rx="1.5" />
          <circle cx="6.6" cy="7.2" r="1.7" />
          <circle cx="11.6" cy="7.2" r="1.3" />
          <circle cx="6.6" cy="11.5" r="1.3" />
          <circle cx="11.6" cy="11.5" r="1.7" />
        </svg>
      );
    case "tv":
      return (
        <svg {...p}>
          <rect x="2.5" y="3.8" width="13" height="8.6" rx="1.4" />
          <path d="M6.4 14.8h5.2M9 12.4v2.4" />
        </svg>
      );
    case "vacuum":
      return (
        <svg {...p}>
          <circle cx="9" cy="9.2" r="5.8" />
          <circle cx="9" cy="9.2" r="1.7" fill="currentColor" stroke="none" />
          <path d="M6.2 6.2a4.2 4.2 0 0 1 5.6 0" />
        </svg>
      );
    case "lock":
      return (
        <svg {...p}>
          <rect x="4" y="8.2" width="10" height="7" rx="1.6" />
          <path d="M6.2 8.2V6a2.8 2.8 0 0 1 5.6 0v2.2" />
          <circle cx="9" cy="11.6" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "pc":
      return (
        <svg {...p}>
          <rect x="2.6" y="3.4" width="12.8" height="8.6" rx="1.3" />
          <path d="M6.2 14.8h5.6M9 12v2.8" />
        </svg>
      );
    case "laptop":
      return (
        <svg {...p}>
          <rect x="3.8" y="3.8" width="10.4" height="7.4" rx="1.1" />
          <path d="M2 13.6h14" />
        </svg>
      );
    case "treadmill":
      return (
        <svg {...p}>
          <path d="M3 13.2h11.5l1-1.6M4.5 13.2l7-3.2M12.5 10l1.6-5.2-2.2-.8" />
        </svg>
      );
    case "washer":
      return (
        <svg {...p}>
          <rect x="3.2" y="2.6" width="11.6" height="12.8" rx="1.5" />
          <path d="M3.2 5.8h11.6" />
          <circle cx="9" cy="10.4" r="3" />
          <path d="M7.2 10.6c.8-.7 1.4.7 2.2 0 .5-.4 1-.3 1.4 0" />
        </svg>
      );
    case "leak":
      return (
        <svg {...p}>
          <path d="M9 2.8C9 2.8 4.4 8 4.4 11.2a4.6 4.6 0 0 0 9.2 0C13.6 8 9 2.8 9 2.8Z" />
        </svg>
      );
    case "scale":
      return (
        <svg {...p}>
          <rect x="3" y="3" width="12" height="12" rx="2.2" />
          <path d="M6.4 7.8a3.2 3.2 0 0 1 5.2 0M9 8.2l1.2-2" />
        </svg>
      );
    case "irrigation":
      return (
        <svg {...p}>
          <path d="M9 15V8.8" />
          <path d="M9 9.5C9 6.5 6.4 4.5 3.6 4.5c0 2.8 2 5 5.4 5Z" />
          <path d="M9 8.2C9 5.5 11.4 3.5 14.4 3.5c0 2.7-1.9 4.7-5.4 4.7Z" />
        </svg>
      );
    case "phone":
      return (
        <svg {...p}>
          <rect x="5.2" y="2.4" width="7.6" height="13.2" rx="1.5" />
          <circle cx="9" cy="13.2" r="0.65" fill="currentColor" stroke="none" />
        </svg>
      );
    case "light":
      return (
        <svg {...p}>
          <path d="M6.5 12.2h5M7.3 14.5h3.4M9 3a4.2 4.2 0 0 0-2.5 7.6c.5.4.8 1 .8 1.6h3.4c0-.6.3-1.2.8-1.6A4.2 4.2 0 0 0 9 3Z" />
        </svg>
      );
    default:
      return (
        <svg {...p}>
          <circle cx="9" cy="9" r="3.5" />
        </svg>
      );
  }
});
