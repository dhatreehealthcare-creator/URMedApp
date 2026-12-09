"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, LogOut, ShoppingBag } from "lucide-react";
import { SiteHeader } from "./site-header";
import { getAuthClient } from "./marketplace-client";
import { STOREFRONT_CATEGORY_QUERIES } from "../lib/storefront-navigation";
import { loadStoredCustomerCart, loadStoredCustomerPincode } from "../lib/customer-cart";

export type AccountNavItem = { key: string; label: string; hint: string; icon: ReactNode };

/**
 * Shared shell for the signed-in / guest customer account area: the same storefront header used by
 * every other customer page, a breadcrumb, a left account card on desktop and a scrollable tab strip
 * on mobile and tablet. It only lays content out; section state and data stay with the caller.
 */
export function CustomerAccountShell({
  items, active, onSelect, title, subtitle, displayName, guestMode, onSignOut, children,
}: {
  items: AccountNavItem[];
  active: string;
  onSelect: (key: string) => void;
  title: string;
  subtitle?: string;
  displayName: string;
  guestMode: boolean;
  onSignOut?: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const [headerQuery, setHeaderQuery] = useState("");
  const [cartCount, setCartCount] = useState(0);
  const [pin, setPin] = useState("");

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setCartCount(loadStoredCustomerCart().reduce((sum, line) => sum + line.quantity, 0));
    setPin(loadStoredCustomerPincode());
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const accountLabel = guestMode ? null : displayName;

  const goSearch = (query: string) => router.push(query.trim() ? `/search?q=${encodeURIComponent(query.trim())}` : "/search");
  const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "U";

  return <main className="site-shell mb-home cs-page">
    <SiteHeader
      accountLabel={accountLabel}
      cartCount={cartCount}
      deliveryLabel={pin ? `PIN ${pin}` : undefined}
      onSearchQueryChange={setHeaderQuery}
      onSearchSubmit={() => goSearch(headerQuery)}
      onSelectCategory={(label) => goSearch(STOREFRONT_CATEGORY_QUERIES[label] ?? label)}
      onSignOut={() => { void getAuthClient().then((client) => client?.auth.signOut()).then(() => onSignOut?.()); }}
      searchQuery={headerQuery}
    />
    <div className="content-section cs-wrap">
      <nav aria-label="Breadcrumb" className="cs-crumbs"><Link href="/">Home</Link><ChevronRight size={14} /><span>My Account</span>{active !== "account" && <><ChevronRight size={14} /><span>{items.find((item) => item.key === active)?.label}</span></>}</nav>
      <div className="cs-layout">
        <aside className="cs-side" aria-label="Account navigation">
          <div className="cs-identity">
            <span className="cs-avatar" aria-hidden="true">{guestMode ? "?" : initials}</span>
            <div><strong>{guestMode ? "Welcome to Medby" : displayName}</strong><small>{guestMode ? "Sign in to see your account" : "Medby customer"}</small></div>
          </div>
          <div className="cs-nav" role="tablist">
            {items.map((item) => <button aria-selected={active === item.key} className={active === item.key ? "active" : ""} key={item.key} onClick={() => onSelect(item.key)} role="tab" type="button">{item.icon}<span>{item.label}</span><ChevronRight className="cs-chev" size={16} /></button>)}
          </div>
          <Link className="cs-shop" href="/search"><ShoppingBag size={17} /> Continue shopping</Link>
          {!guestMode && onSignOut && <button className="cs-logout" onClick={onSignOut} type="button"><LogOut size={17} /> Log out</button>}
        </aside>
        <section className="cs-main">
          <header className="cs-title"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</header>
          {children}
        </section>
      </div>
    </div>
  </main>;
}
