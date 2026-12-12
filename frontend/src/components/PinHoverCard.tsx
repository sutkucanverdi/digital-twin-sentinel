import { useLayoutEffect, useRef, useState } from "react";
import { deviceKindLabel, PIN_STATE_COLOR, PIN_STATE_LABEL, type PinHealthState, ZONE_COLOR } from "../devices";
import type { ZoneId } from "../types";
import { DeviceIcon } from "./DeviceIcon";

export interface PinCardItem {
  id: string;
  name: string;
  kind: string;
  roomName: string;
  zone: ZoneId;
  zoneName: string;
  stateLine: string;
  health: PinHealthState;
}

export interface PinCardTarget {
  /** Screen coordinates relative to the 3D container. */
  x: number;
  y: number;
  pinned: boolean;
  items: PinCardItem[];
}

const EDGE_PAD = 12;
const PIN_GAP = 22;

/**
 * Single shared floating card for device pins and pin clusters.
 * Positioned outside the WebGL canvas in screen coordinates with edge-clamping
 * so it never causes layout jumps or clips at viewport boundaries.
 */
export function PinHoverCard({
  target,
  containerWidth,
  containerHeight,
  rightInset = 0,
  showZone,
  onSelectDevice,
  onClose,
  onMouseEnterCard,
  onMouseLeaveCard,
}: {
  target: PinCardTarget | null;
  containerWidth: number;
  containerHeight: number;
  rightInset?: number;
  showZone: boolean;
  onSelectDevice: (id: string) => void;
  onClose: () => void;
  onMouseEnterCard: () => void;
  onMouseLeaveCard: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 248, h: 100 });

  useLayoutEffect(() => {
    if (!target || !cardRef.current) return;
    const r = cardRef.current.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      setSize((prev) =>
        Math.abs(prev.w - r.width) > 1 || Math.abs(prev.h - r.height) > 1
          ? { w: r.width, h: r.height }
          : prev,
      );
    }
  }, [target]);

  if (!target || target.items.length === 0) return null;

  const isCluster = target.items.length > 1;
  const cw = size.w || (isCluster ? 276 : 248);
  const ch = size.h || (isCluster ? 180 : 96);

  // Place to the right of the pin if there is room (accounting for open side drawer), otherwise flip left.
  const usableWidth = Math.max(320, containerWidth - rightInset);
  const canRight = target.x + PIN_GAP + cw + EDGE_PAD <= usableWidth;
  const rawLeft = canRight ? target.x + PIN_GAP : target.x - PIN_GAP - cw;
  const left = Math.max(EDGE_PAD, Math.min(usableWidth - cw - EDGE_PAD, rawLeft));

  const rawTop = target.y - Math.min(ch * 0.42, 48);
  const top = Math.max(70, Math.min(containerHeight - ch - EDGE_PAD, rawTop));

  if (!isCluster) {
    const item = target.items[0];
    const ring = PIN_STATE_COLOR[item.health];
    return (
      <div
        ref={cardRef}
        className="pin-card glass"
        style={{ left, top }}
        role="tooltip"
        onMouseEnter={onMouseEnterCard}
        onMouseLeave={onMouseLeaveCard}
      >
        <div className="pin-card-head">
          <span className="pin-card-icon" style={{ borderColor: ring, color: ring }}>
            <DeviceIcon kind={item.kind} size={14} />
          </span>
          <div className="pin-card-titles">
            <b className="pin-card-name">{item.name}</b>
            <span className="pin-card-meta">
              {item.roomName} · {deviceKindLabel(item.kind)}
              {showZone && (
                <>
                  {" · "}
                  <span style={{ color: ZONE_COLOR[item.zone] }}>{item.zoneName}</span>
                </>
              )}
            </span>
          </div>
          <span className={`pin-card-badge state-${item.health}`}>{PIN_STATE_LABEL[item.health]}</span>
        </div>
        <p className="pin-card-state">{item.stateLine}</p>
        <div className="pin-card-foot">Click for details</div>
      </div>
    );
  }

  const rooms = Array.from(new Set(target.items.map((it) => it.roomName)));
  const roomSubtitle = rooms.length === 1 ? rooms[0] : `${rooms.slice(0, 2).join(", ")}${rooms.length > 2 ? "…" : ""}`;

  return (
    <div
      ref={cardRef}
      className="pin-card pin-card-cluster glass"
      style={{ left, top }}
      role="dialog"
      aria-label={`${target.items.length} grouped devices in ${roomSubtitle}`}
      onMouseEnter={onMouseEnterCard}
      onMouseLeave={onMouseLeaveCard}
    >
      <div className="pin-cluster-head">
        <div>
          <b className="pin-card-name">{target.items.length} devices here</b>
          <span className="pin-card-meta">{roomSubtitle}</span>
        </div>
        {target.pinned && (
          <button
            type="button"
            className="pin-cluster-close"
            aria-label="Close grouped device list"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            ✕
          </button>
        )}
      </div>
      <ul className="pin-cluster-list">
        {target.items.map((item) => {
          const ring = PIN_STATE_COLOR[item.health];
          const kindLabel = deviceKindLabel(item.kind);
          const showKind = kindLabel.toLowerCase() !== item.name.toLowerCase();
          return (
            <li key={item.id}>
              <button
                type="button"
                className="pin-cluster-row"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectDevice(item.id);
                  onClose();
                }}
              >
                <span className="pin-cluster-dot" style={{ borderColor: ring, color: ring }}>
                  <DeviceIcon kind={item.kind} size={13} />
                </span>
                <span className="pin-cluster-info">
                  <span className="pin-cluster-name">{item.name}</span>
                  <span className="pin-cluster-state">
                    {showKind ? `${kindLabel} · ${item.stateLine}` : item.stateLine}
                  </span>
                </span>
                <span className="pin-cluster-go" aria-hidden="true">›</span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="pin-card-foot">Pick a device for details</div>
    </div>
  );
}
