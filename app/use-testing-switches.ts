"use client";

import { useEffect, useState } from "react";
import { getRuntimeConfig } from "./marketplace-client";

/** The staging-only testing switches that are on. Empty in production and until the setting is known. */
export function useTestingSwitches(): string[] {
  const [active, setActive] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void getRuntimeConfig().then((config) => { if (live) setActive(config.testingSwitches ?? []); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return active;
}
