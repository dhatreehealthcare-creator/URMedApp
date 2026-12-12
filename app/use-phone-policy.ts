"use client";

import { useEffect, useState } from "react";
import { getRuntimeConfig } from "./marketplace-client";

/**
 * Whether a pharmacy must give a verified phone. True unless staging has turned it off for testing
 * (see lib/phone-policy.ts). It stays true until the setting is known, so nothing is skipped by mistake.
 */
export function usePhoneRequiredForVendors(): boolean {
  const [required, setRequired] = useState(true);
  useEffect(() => {
    let live = true;
    void getRuntimeConfig().then((config) => { if (live) setRequired(config.phoneRequiredForVendors !== false); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return required;
}
