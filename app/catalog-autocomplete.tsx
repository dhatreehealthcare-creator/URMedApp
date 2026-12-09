"use client";

import { useEffect, useRef, useState } from "react";
import type { CatalogManufacturerSuggestion, CatalogMedicineSuggestion } from "../lib/medicine-catalog-search";

/**
 * Generic debounced typeahead over the ungoverned catalog_* reference tables
 * (see db/pg/0012_medicine_catalog_reference.sql). Used as a fill-helper on
 * free-text name fields — picking a suggestion only pre-fills other form
 * fields via onSelect; it never bypasses the existing governance workflow.
 */
function useCatalogSuggestions<T>(endpoint: string, query: string, minLength = 3) {
  const [suggestions, setSuggestions] = useState<T[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const clean = query.trim();
    if (clean.length < minLength) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ q: clean, limit: "10" });
        const response = await fetch(`${endpoint}?${params}`, { signal: controller.signal });
        if (!response.ok) return;
        const payload = (await response.json()) as { suggestions: T[] };
        setSuggestions(payload.suggestions ?? []);
      } catch {
        // Silent suggestion abort/network recovery
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [endpoint, query, minLength]);

  return { suggestions, loading };
}

export function MedicineNameAutocomplete({
  value,
  onChange,
  onSelect,
  placeholder,
  disabled,
  required,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  onSelect: (suggestion: CatalogMedicineSuggestion) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  maxLength?: number;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { suggestions } = useCatalogSuggestions<CatalogMedicineSuggestion>("/api/catalog-reference/medicines/search", value);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="catalog-autocomplete" ref={containerRef}>
      <input
        disabled={disabled}
        maxLength={maxLength}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        required={required}
        value={value}
      />
      {open && suggestions.length > 0 && (
        <ul className="catalog-autocomplete-list">
          {suggestions.map((suggestion) => (
            <li key={suggestion.id}>
              <button
                onClick={() => {
                  onSelect(suggestion);
                  setOpen(false);
                }}
                type="button"
              >
                <span className="catalog-autocomplete-name">
                  {suggestion.name}
                  {!suggestion.isAvailable && <em className="catalog-autocomplete-flag">{suggestion.indiaStatus}</em>}
                </span>
                <small>{[suggestion.manufacturerName, suggestion.composition].filter(Boolean).join(" · ")}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ManufacturerNameAutocomplete({
  value,
  onChange,
  onSelect,
  placeholder,
  disabled,
  required,
  maxLength,
}: {
  value: string;
  onChange: (value: string) => void;
  onSelect: (suggestion: CatalogManufacturerSuggestion) => void;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  maxLength?: number;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { suggestions } = useCatalogSuggestions<CatalogManufacturerSuggestion>("/api/catalog-reference/manufacturers/search", value);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="catalog-autocomplete" ref={containerRef}>
      <input
        disabled={disabled}
        maxLength={maxLength}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder={placeholder}
        required={required}
        value={value}
      />
      {open && suggestions.length > 0 && (
        <ul className="catalog-autocomplete-list">
          {suggestions.map((suggestion) => (
            <li key={suggestion.id}>
              <button
                onClick={() => {
                  onSelect(suggestion);
                  setOpen(false);
                }}
                type="button"
              >
                <span className="catalog-autocomplete-name">{suggestion.name}</span>
                <small>{suggestion.mainCategory}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
