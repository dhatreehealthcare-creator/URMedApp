"use client";

import { useEffect, useId, useState, type InputHTMLAttributes } from "react";

type Named = { name: string };

/**
 * A search box that suggests medicine names after three letters. It uses the
 * browser's own suggestion list, so it drops into any existing search form:
 * picking a name just fills the box, and submitting searches as before.
 */
export function MedicineSearchInput(props: InputHTMLAttributes<HTMLInputElement> & { value: string }) {
  const listId = useId();
  const [names, setNames] = useState<string[]>([]);
  const query = props.value.trim();

  useEffect(() => {
    if (query.length < 3) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/catalog/suggest?${new URLSearchParams({ q: query, limit: "7" })}`, { signal: controller.signal });
        if (!response.ok) return;
        const payload = (await response.json()) as { suggestions?: Named[]; referenceSuggestions?: Named[] };
        setNames([...new Set([...(payload.suggestions ?? []), ...(payload.referenceSuggestions ?? [])].map((item) => item.name))]);
      } catch {
        // A missed suggestion never blocks searching.
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query]);

  return <>
    <input {...props} autoComplete="off" list={listId} />
    <datalist id={listId}>{query.length >= 3 && names.map((name) => <option key={name} value={name} />)}</datalist>
  </>;
}
