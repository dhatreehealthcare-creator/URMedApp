import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const files = readdirSync("app").filter((name) => name.endsWith(".css")).map((name) => ({ name, css: readFileSync(`app/${name}`, "utf8") }));
const globals = files.find((file) => file.name === "globals.css").css;

test("every font size comes from the shared type scale", () => {
  const loose = [];
  for (const { name, css } of files) {
    for (const match of css.matchAll(/font-size:\s*([^;}]+)/g)) {
      const value = match[1].trim().replace(/\s*!important$/, "");
      if (/^var\(--fs-[a-z0-9-]+\)$/.test(value) || value === "max(var(--fs-body), 16px)" || /^inherit$/.test(value) || /^clamp\(.*(var\(--fs-|rem)/.test(value)) continue;
      loose.push(`${name}: ${value}`);
    }
  }
  assert.deepEqual(loose, []);
});

test("the type scale never goes below 12px and uses rem so phones can scale it", () => {
  const tokens = [...globals.matchAll(/--fs-[a-z0-9-]+:\s*([0-9.]+)rem/g)].map((match) => Number(match[1]) * 16);
  assert.ok(tokens.length >= 10);
  assert.ok(Math.min(...tokens) >= 12);
  assert.doesNotMatch(globals, /--fs-[a-z0-9-]+:\s*[0-9.]+px/);
});

test("one font family is used everywhere", () => {
  const other = [];
  for (const { name, css } of files) {
    const withoutFontFace = css.replace(/@font-face\s*\{[^}]*\}/g, "");
    for (const match of withoutFontFace.matchAll(/font-family:\s*([^;}]+)/g)) {
      const value = match[1].trim();
      if (value !== "var(--font-app)" && value !== "inherit") other.push(`${name}: ${value}`);
    }
  }
  assert.deepEqual(other, []);
});

test("form fields are at least 16px so iPhones do not zoom in when one is tapped", () => {
  assert.match(globals, /input:not\(\[type="checkbox"\]\)[^{]*select, textarea \{ font-size: max\(var\(--fs-body\), 16px\) !important; \}/);
  assert.match(globals, /text-size-adjust: 100%/);
});
