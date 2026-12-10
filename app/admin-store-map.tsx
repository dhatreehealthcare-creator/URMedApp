"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, LocateFixed, Minus, Plus, Store as StoreIcon } from "lucide-react";
import styles from "./admin-stores.module.css";

export type StorePointer = {
  vendorId: number; profileId: number | null; businessName: string; city: string;
  active: boolean; published: boolean; latitude: number; longitude: number;
};

const KM_PER_DEGREE = 111.32;

/** The largest round distance that fits in about a quarter of the map. */
function scaleStep(kilometres: number) {
  const power = 10 ** Math.floor(Math.log10(kilometres));
  return ([5, 2, 1].find((factor) => factor * power <= kilometres) ?? 1) * power;
}

/**
 * Plots stores from their stored coordinates. It deliberately draws no street
 * map: loading outside map tiles would reveal private store locations to a third party.
 */
export function AdminStoreMap({ points, selectedId, onSelect, onOpen, tall = false }: {
  points: StorePointer[];
  selectedId: number | null;
  onSelect: (vendorId: number | null) => void;
  onOpen: (store: StorePointer) => void;
  tall?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 360, height: 440 });
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth || 360, height: element.clientHeight || 440 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A new set of stores starts zoomed to fit all of them.
  const key = points.map((point) => point.vendorId).join(",");
  const [shownKey, setShownKey] = useState(key);
  if (shownKey !== key) { setShownKey(key); setZoom(1); }

  const frame = useMemo(() => {
    const latitudes = points.map((point) => point.latitude), longitudes = points.map((point) => point.longitude);
    const latitude = points.length ? (Math.min(...latitudes) + Math.max(...latitudes)) / 2 : 22;
    const longitude = points.length ? (Math.min(...longitudes) + Math.max(...longitudes)) / 2 : 80;
    const east = KM_PER_DEGREE * Math.cos((latitude * Math.PI) / 180);
    // At least 4 km across, so a single store is not shown at an absurd scale.
    const width = Math.max(4, points.length ? (Math.max(...longitudes) - Math.min(...longitudes)) * east : 0);
    const height = Math.max(4, points.length ? (Math.max(...latitudes) - Math.min(...latitudes)) * KM_PER_DEGREE : 0);
    return { latitude, longitude, east, width, height };
  }, [points]);

  const selected = points.find((point) => point.vendorId === selectedId) ?? null;
  const kmPerPixel = Math.max(frame.width / Math.max(1, size.width - 90), frame.height / Math.max(1, size.height - 110)) / zoom;
  // When zoomed in, keep the selected store in the middle.
  const centre = selected && zoom > 1 ? selected : frame;
  const place = (point: { latitude: number; longitude: number }) => ({
    left: size.width / 2 + ((point.longitude - centre.longitude) * frame.east) / kmPerPixel,
    top: size.height / 2 - ((point.latitude - centre.latitude) * KM_PER_DEGREE) / kmPerPixel,
  });
  const inView = ({ left, top }: { left: number; top: number }) => left >= 0 && left <= size.width && top >= 0 && top <= size.height;
  const scale = scaleStep((size.width / 4) * kmPerPixel);
  const card = selected ? place(selected) : null;

  return <div aria-label="Store locations" className={`${styles.map} ${tall ? styles.mapTall : ""}`} ref={box} role="group">
    {points.map((point) => {
      const position = place(point);
      if (!inView(position)) return null;
      return <button aria-label={`${point.businessName}, ${point.active ? "active" : "inactive"}`} aria-pressed={point.vendorId === selectedId}
        className={`${styles.marker} ${point.active ? "" : styles.markerOff}`} key={point.vendorId}
        onClick={() => onSelect(point.vendorId === selectedId ? null : point.vendorId)} style={position} title={point.businessName} type="button">
        <StoreIcon size={15} />
      </button>;
    })}
    {selected && card && inView(card) && <button className={`${styles.popup} ${card.top < 170 ? styles.popupBelow : ""}`} onClick={() => onOpen(selected)}
      style={{ left: Math.min(size.width - 118, Math.max(118, card.left)), top: card.top }} type="button">
      <span className={styles.popupIcon}><StoreIcon size={19} /></span>
      <span>
        <strong>{selected.businessName}</strong>
        <small>{selected.city || "Town not recorded"} · {selected.published ? "public point" : "private registered point"}</small>
        <em className={selected.active ? styles.activeTag : styles.inactiveTag}>{selected.active ? "Active" : "Inactive"}</em>
      </span>
      <ChevronRight size={17} />
    </button>}
    {points.length === 0 && <p className={styles.mapEmpty}>None of these stores has a map location.</p>}
    <div className={styles.zoom}>
      <button aria-label="Zoom in" disabled={zoom >= 64 || !points.length} onClick={() => setZoom(zoom * 2)} type="button"><Plus size={18} /></button>
      <button aria-label="Zoom out" disabled={zoom <= 0.25 || !points.length} onClick={() => setZoom(zoom / 2)} type="button"><Minus size={18} /></button>
      <button aria-label="Show all stores" disabled={zoom === 1 || !points.length} onClick={() => setZoom(1)} type="button"><LocateFixed size={17} /></button>
    </div>
    {points.length > 0 && <span className={styles.scale} style={{ width: scale / kmPerPixel }}>{scale >= 1 ? `${scale} km` : `${Math.round(scale * 1000)} m`}</span>}
    <span className={styles.caption}>North up · no external map tiles</span>
  </div>;
}
