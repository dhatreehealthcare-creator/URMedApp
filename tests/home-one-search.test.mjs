import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("the home page has one search bar, in the header, and one upload banner", () => {
  const home = read("../app/page.tsx");
  assert.doesNotMatch(home, /mb-hero-search|mb-search-modes|mb-upload-rx|role="search"/, "no second search or upload card on the home page");
  assert.match(home, /<HomeBanners \/>/);
  assert.match(home, /onSearchModeChange=/);
  assert.match(home, /searchPanel=\{suggestionsPanel\}/);
  const header = read("../app/site-header.tsx");
  assert.equal([...header.matchAll(/role="search"/g)].length, 1, "the header has the only search form");
  assert.match(header, /aria-label="Search type"/);
});

test("each category appears once in the header, under All Categories", () => {
  const header = read("../app/site-header.tsx");
  for (const label of ["Wellness", "Baby Care", "Health Devices", "Personal Care", "Hospital Essentials"]) {
    assert.doesNotMatch(header, new RegExp(`onSelectCategory\\?\\.\\("${label}"\\)`), `${label} must not be a second link in the header row`);
  }
  assert.match(header, /SITE_HEADER_CATEGORIES\.map/);
  assert.match(header, /site-header-nav-offers/);
});

test("the banners move on by themselves but respect reduced motion and can be paused", () => {
  const banners = read("../app/home-banners.tsx");
  assert.match(banners, /prefers-reduced-motion: reduce/);
  assert.match(banners, /onMouseEnter=\{\(\) => setPaused\(true\)\}/);
  assert.match(banners, /aria-roledescription="carousel"/);
  assert.match(banners, /Upload prescription/);
});

test("no storefront page repeats the header's search with a second box of its own", () => {
  for (const file of ["search/page", "checkout-delivery-client", "customer-cart-client", "medicine-alternatives-client", "medicine-detail-client", "order-confirmation-client", "payment-client", "prescription-status-client", "prescription-upload-client", "review-client"]) {
    assert.doesNotMatch(read(`../app/${file}.tsx`), /sr-mobile-search|role="search"/, `${file} has its own search box`);
  }
  assert.doesNotMatch(read("../app/globals.css"), /\.sr-mobile-search/);
});
