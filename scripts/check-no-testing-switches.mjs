#!/usr/bin/env node
/**
 * Fails if a Worker config still contains a staging-only testing switch.
 * Run it on the config you are about to deploy to production:
 *   npm run check:no-testing-switches -- path/to/wrangler.json
 */
import { readFileSync } from "node:fs";

const path = process.argv[2];
if (!path) {
  console.error("Give the config file to check, for example: npm run check:no-testing-switches -- dist/server/wrangler.json");
  process.exit(2);
}
const config = JSON.parse(readFileSync(path, "utf8"));
const found = Object.keys(config.vars ?? {}).filter((name) => name.endsWith("_FOR_TESTING"));
if (found.length) {
  console.error(`${path} still has testing switches: ${found.join(", ")}\nRemove them before launch. See docs/PRE-PRODUCTION-TESTING-SWITCHES.md.`);
  process.exit(1);
}
console.log(`${path} has no testing switches.`);
