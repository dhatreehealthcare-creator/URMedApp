"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, Marker } from "leaflet";
import { ChevronRight, LocateFixed, Minus, Plus, Store as StoreIcon } from "lucide-react";
import styles from "./admin-stores.module.css";

export type StorePointer = {
  vendorId: number; profileId: number | null; businessName: string; city: string;
  active: boolean; published: boolean; latitude: number; longitude: number;
};

const PIN_ICON = '<span><svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l1.5-5h15L21 9M4 9v11h16V9M3 9h18M9 20v-6h6v6"/></svg></span>';
type Leaflet = typeof import("leaflet");

/**
 * Registered stores on an OpenStreetMap street map, at their stored coordinates.
 * The owner chose street tiles on 11 December 2026: the map provider can tell
 * which area is being viewed, but is sent no store names or records.
 */
export function AdminStoreMap({ points, selectedId, onSelect, onOpen, tall = false }: {
  points: StorePointer[];
  selectedId: number | null;
  onSelect: (vendorId: number | null) => void;
  onOpen: (store: StorePointer) => void;
  tall?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ instance: LeafletMap; L: Leaflet } | null>(null);
  const [visible, setVisible] = useState(false);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [, setMoved] = useState(0);
  const markers = useRef(new Map<number, Marker>());
  const select = useRef({ onSelect, selectedId });
  useEffect(() => { select.current = { onSelect, selectedId }; });

  // No map, and so no tile requests, until the box is actually on screen.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setVisible(element.clientWidth > 0);
    measure();
    const observer = new ResizeObserver(() => { measure(); setMoved((value) => value + 1); });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let instance: LeafletMap | null = null;
    let observer: ResizeObserver | null = null;
    const created = markers.current;
    void import("leaflet").then((L) => {
      if (cancelled || !canvas.current) return;
      instance = L.map(canvas.current, { zoomControl: false, center: [22, 80], zoom: 4 });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
        maxZoom: 19,
      }).on("tileerror", () => setTilesFailed(true)).on("tileload", () => setTilesFailed(false)).addTo(instance);
      instance.on("move zoom resize", () => setMoved((value) => value + 1));
      observer = new ResizeObserver(() => instance?.invalidateSize());
      observer.observe(canvas.current);
      setMap({ instance, L });
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
      instance?.remove();
      created.clear();
      setMap(null);
    };
  }, [visible]);

  const fit = (current: NonNullable<typeof map>) => {
    if (!points.length) return;
    current.instance.fitBounds(current.L.latLngBounds(points.map((point) => [point.latitude, point.longitude])), { padding: [48, 48], maxZoom: 15, animate: false });
  };

  const key = points.map((point) => `${point.vendorId}:${point.latitude},${point.longitude}:${point.active}`).join("|");
  useEffect(() => {
    if (!map) return;
    for (const marker of markers.current.values()) marker.remove();
    markers.current.clear();
    for (const point of points) {
      const marker = map.L.marker([point.latitude, point.longitude], {
        icon: map.L.divIcon({ className: `${styles.pin} ${point.active ? "" : styles.pinOff}`, html: PIN_ICON, iconSize: [32, 38], iconAnchor: [16, 38] }),
        title: point.businessName,
      }).addTo(map.instance);
      marker.on("click", () => select.current.onSelect(select.current.selectedId === point.vendorId ? null : point.vendorId));
      marker.getElement()?.setAttribute("aria-label", `${point.businessName}, ${point.active ? "active" : "inactive"}`);
      markers.current.set(point.vendorId, marker);
    }
    // A new set of stores starts zoomed to fit all of them.
    fit(map);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, key]);

  const selected = points.find((point) => point.vendorId === selectedId) ?? null;
  useEffect(() => {
    if (!map) return;
    for (const [vendorId, marker] of markers.current) {
      const chosen = vendorId === selectedId;
      marker.getElement()?.setAttribute("aria-pressed", String(chosen));
      marker.setZIndexOffset(chosen ? 1000 : 0);
    }
    if (selected && !map.instance.getBounds().pad(-0.15).contains([selected.latitude, selected.longitude])) {
      map.instance.panTo([selected.latitude, selected.longitude], { animate: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, selectedId, key]);

  const size = map?.instance.getSize();
  const at = map && selected ? map.instance.latLngToContainerPoint([selected.latitude, selected.longitude]) : null;
  const cardShown = at && size && at.x >= 0 && at.x <= size.x && at.y >= 0 && at.y <= size.y;

  return <div aria-label="Store locations" className={`${styles.map} ${tall ? styles.mapTall : ""}`} ref={box} role="group">
    <div className={styles.canvas} ref={canvas} />
    {selected && cardShown && <button className={`${styles.popup} ${at.y < 170 ? styles.popupBelow : ""}`} onClick={() => onOpen(selected)}
      style={{ left: Math.min(size.x - 118, Math.max(118, at.x)), top: at.y }} type="button">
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
      <button aria-label="Zoom in" disabled={!map} onClick={() => map?.instance.zoomIn()} type="button"><Plus size={18} /></button>
      <button aria-label="Zoom out" disabled={!map} onClick={() => map?.instance.zoomOut()} type="button"><Minus size={18} /></button>
      <button aria-label="Show all stores" disabled={!map || !points.length} onClick={() => map && fit(map)} type="button"><LocateFixed size={17} /></button>
    </div>
    {tilesFailed && <p className={styles.tileError} role="status">The street map could not load. Store positions are still shown.</p>}
  </div>;
}
