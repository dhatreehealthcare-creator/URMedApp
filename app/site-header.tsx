"use client";

import { useEffect, useState, type InputHTMLAttributes, type ReactNode } from "react";
import Link from "next/link";
import { BrandLogo } from "./brand-logo";
import {
  Boxes,
  ChevronDown,
  ClipboardList,
  HeartPulse,
  Home,
  MapPin,
  Menu,
  Package,
  Pill,
  Search,
  ShoppingCart,
  Sparkles,
  Stethoscope,
  Tag,
  UserRound,
} from "lucide-react";
import { MedicineSearchInput } from "./medicine-search-input";

export type SiteHeaderCategory = { label: string; icon: typeof Pill };

export const SITE_HEADER_CATEGORIES: SiteHeaderCategory[] = [
  { label: "Medicines", icon: Pill },
  { label: "Wellness", icon: HeartPulse },
  { label: "Baby Care", icon: Package },
  { label: "Health Devices", icon: Stethoscope },
  { label: "Personal Care", icon: Sparkles },
  { label: "Hospital Essentials", icon: Boxes },
];

export function SiteHeader({
  deliveryLabel,
  onDeliveryClick,
  searchQuery,
  onSearchQueryChange,
  onSearchSubmit,
  searchPlaceholder = "Search medicines, brands, salts",
  cartCount = 0,
  onSelectCategory,
  activeNav,
  accountLabel,
  onSignOut,
  searchMode,
  onSearchModeChange,
  searchPanel,
  searchInputProps,
}: {
  deliveryLabel?: string;
  onDeliveryClick?: () => void;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchSubmit: () => void;
  searchPlaceholder?: string;
  cartCount?: number;
  onSelectCategory?: (label: string) => void;
  activeNav?: string;
  accountLabel?: string | null;
  onSignOut?: () => void;
  /** The home page lets people pick All, Brand, Generic or Salt inside the one search bar. */
  searchMode?: string;
  onSearchModeChange?: (mode: string) => void;
  /** Extra content under the search bar, such as live suggestions. */
  searchPanel?: ReactNode;
  searchInputProps?: InputHTMLAttributes<HTMLInputElement>;
}) {
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  // Each category appears once, under All Categories. The page you are on is marked there.
  const activeNavLabel = ({ medicines: "Medicines", wellness: "Wellness", baby: "Baby Care", devices: "Health Devices" } as Record<string, string>)[activeNav ?? ""] ?? "";
  const [mobileOpen, setMobileOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  // Only one dropdown at a time; clicking elsewhere or pressing Escape closes them.
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!(event.target as Element).closest?.(".site-header-account, .site-header-categories")) { setAccountMenuOpen(false); setCategoriesOpen(false); }
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setAccountMenuOpen(false); setCategoriesOpen(false); } };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape); };
  }, []);

  return (
    <header className="site-header">
      <div className="site-header-top">
        <Link className="site-header-brand" href="/" aria-label="Medby home"><BrandLogo /></Link>

        <button
          className="site-header-delivery"
          onClick={onDeliveryClick}
          type="button"
        >
          <MapPin size={17} />
          <span>
            <small>Deliver to</small>
            <strong>{deliveryLabel || "Choose your location"}</strong>
          </span>
          <ChevronDown size={15} />
        </button>

        <div className="site-header-search-wrap">
        <form
          className="site-header-search"
          onSubmit={(event) => {
            event.preventDefault();
            onSearchSubmit();
          }}
          role="search"
        >
          <Search size={17} />
          {onSearchModeChange && (
            <select aria-label="Search type" className="site-header-search-type" onChange={(event) => onSearchModeChange(event.target.value)} value={searchMode ?? "all"}>
              <option value="all">All</option>
              <option value="brand">Brand</option>
              <option value="generic">Generic</option>
              <option value="composition">Salt</option>
            </select>
          )}
          {searchPanel !== undefined ? (
            <input
              aria-label="Search for medicines, brands or salt composition"
              autoComplete="off"
              {...searchInputProps}
              onChange={(event) => { onSearchQueryChange(event.target.value); searchInputProps?.onChange?.(event); }}
              placeholder={searchPlaceholder}
              value={searchQuery}
            />
          ) : (
            <MedicineSearchInput
              aria-label="Search for medicines, brands or salt composition"
              onChange={(event) => onSearchQueryChange(event.target.value)}
              placeholder={searchPlaceholder}
              value={searchQuery}
            />
          )}
          <button type="submit">Search</button>
        </form>
        {searchPanel}
        </div>

        <div className="site-header-actions">
          <Link className="site-header-action" href="/customer?section=history">
            <ClipboardList size={19} />
            <span>Orders</span>
          </Link>
          <div className="site-header-account">
            <button
              aria-expanded={accountMenuOpen}
              className="site-header-action"
              onClick={() => { setCategoriesOpen(false); setAccountMenuOpen((current) => !current); }}
              type="button"
            >
              <UserRound size={19} />
              <span>{accountLabel || "Sign In"}</span>
              <ChevronDown className="site-header-account-chevron" size={14} />
            </button>
            {accountMenuOpen && (
              <div className="site-header-account-menu" role="menu">
                {accountLabel ? (
                  <>
                    <Link href="/customer" onClick={() => setAccountMenuOpen(false)} role="menuitem">My Account</Link>
                    <Link href="/customer?section=history" onClick={() => setAccountMenuOpen(false)} role="menuitem">My Orders</Link>
                    <Link href="/customer?section=reminders" onClick={() => setAccountMenuOpen(false)} role="menuitem">Pill Reminders</Link>
                    <button onClick={() => { setAccountMenuOpen(false); onSignOut?.(); }} role="menuitem" type="button">Sign Out</button>
                  </>
                ) : (
                  <>
                    <Link href="/customer" onClick={() => setAccountMenuOpen(false)} role="menuitem">Sign In</Link>
                    <Link href="/customer" onClick={() => setAccountMenuOpen(false)} role="menuitem">Register</Link>
                  </>
                )}
              </div>
            )}
          </div>
          <Link className="site-header-action site-header-cart" href="/cart">
            <span className="site-header-cart-icon">
              <ShoppingCart size={19} />
              <b>{cartCount}</b>
            </span>
            <span>Cart</span>
          </Link>
        </div>

        <button
          aria-expanded={mobileOpen}
          aria-label="Open menu"
          className="site-header-burger"
          onClick={() => setMobileOpen((current) => !current)}
          type="button"
        >
          <Menu size={22} />
        </button>
      </div>

      <nav className={`site-header-nav ${mobileOpen ? "open" : ""}`} aria-label="Category navigation">
        <div className="site-header-categories">
          <button
            aria-expanded={categoriesOpen}
            className="site-header-categories-trigger"
            onClick={() => { setAccountMenuOpen(false); setCategoriesOpen((current) => !current); }}
            type="button"
          >
            <Menu size={16} /> All Categories <ChevronDown size={14} />
          </button>
          {(categoriesOpen || mobileOpen) && (
            <div className="site-header-categories-menu" role="menu">
              {SITE_HEADER_CATEGORIES.map(({ label, icon: Icon }) => (
                <button
                  aria-current={activeNavLabel === label ? "true" : undefined}
                  className={activeNavLabel === label ? "active" : ""}
                  key={label}
                  onClick={() => {
                    setCategoriesOpen(false);
                    setMobileOpen(false);
                    onSelectCategory?.(label);
                  }}
                  role="menuitem"
                  type="button"
                >
                  <Icon size={16} /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
        <Link className="site-header-nav-offers" href="/search?sort=discount_desc"><Tag size={14} /> Offers</Link>
        <Link className="site-header-nav-mobile-only" href="/"><Home size={15} /> Home</Link>
      </nav>
    </header>
  );
}
