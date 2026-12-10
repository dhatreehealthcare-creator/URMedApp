"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Bell, Boxes, ChevronDown, FileText, Home, KeyRound, Landmark, LayoutGrid, LogOut, MapPin, Menu, PackagePlus,
  Pill, Receipt, Search, ShieldCheck, ShoppingBag, Store, UserRound, X, Building2, Factory,
} from "lucide-react";
import { BrandLogo } from "./brand-logo";

export type VendorNavKey =
  | "overview" | "orders" | "prescriptions" | "sales" | "inventory" | "purchase" | "products" | "masters"
  | "manufacturers" | "reports" | "alerts" | "profile" | "registration" | "branches" | "bankDetails" | "changePassword";

export type VendorShellMeta = { businessName?: string; address?: string; unreadNotifications?: number; pendingPrescriptions?: number };

type NavItem = { key: VendorNavKey; label: string; icon: ReactNode; badge?: number; children?: { key: VendorNavKey; label: string; icon: ReactNode }[] };

const ICON = 17;

/**
 * Vendor workspace shell using the shared Medby header language: exact brand logo, store identity,
 * search field, notifications, account menu, horizontal navigation on desktop/tablet and a
 * bottom navigation with a "More" sheet on mobile. It owns layout only; section state and every
 * section's content stay with the caller.
 */
export function VendorPortalShell({
  active, onSelect, meta, userName, onSignOut, onBack, children,
}: {
  active: VendorNavKey;
  onSelect: (key: VendorNavKey) => void;
  meta: VendorShellMeta;
  userName: string;
  onSignOut?: () => void;
  onBack: () => void;
  children: ReactNode;
}) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchNote, setSearchNote] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (event: MouseEvent) => { if (!(event.target as Element).closest?.(".vs-menu, .vs-nav-item, .vs-account")) { setAccountOpen(false); setOpenMenu(null); } };
    const dismiss = () => setOpenMenu(null);
    document.addEventListener("mousedown", close);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => { document.removeEventListener("mousedown", close); window.removeEventListener("resize", dismiss); window.removeEventListener("scroll", dismiss, true); };
  }, []);

  const nav: NavItem[] = [
    { key: "overview", label: "Dashboard", icon: <Home size={ICON} /> },
    { key: "orders", label: "Orders", icon: <ShoppingBag size={ICON} /> },
    { key: "prescriptions", label: "Prescriptions", icon: <ShieldCheck size={ICON} />, badge: meta.pendingPrescriptions },
    { key: "sales", label: "Sales", icon: <Receipt size={ICON} /> },
    { key: "inventory", label: "Inventory", icon: <Boxes size={ICON} />, children: [
      { key: "inventory", label: "Stock Entry", icon: <Boxes size={ICON} /> },
      { key: "products", label: "Product Master", icon: <Pill size={ICON} /> },
      { key: "purchase", label: "Purchase Orders", icon: <PackagePlus size={ICON} /> },
      { key: "masters", label: "Suppliers (Stockist)", icon: <Building2 size={ICON} /> },
      { key: "manufacturers", label: "Manufacturers", icon: <Factory size={ICON} /> },
      { key: "branches", label: "Branches & Stock Ledger", icon: <Store size={ICON} /> },
      { key: "alerts", label: "Stock Alerts", icon: <Bell size={ICON} /> },
    ] },
    { key: "reports", label: "Reports", icon: <FileText size={ICON} /> },
  ];
  const inventoryKeys: VendorNavKey[] = ["inventory", "products", "purchase", "masters", "manufacturers", "branches", "alerts"];
  const isActive = (item: NavItem) => item.children ? inventoryKeys.includes(active) : active === item.key;
  const initials = userName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "V";
  const choose = (key: VendorNavKey) => { onSelect(key); setOpenMenu(null); setAccountOpen(false); setMoreOpen(false); };

  const moreItems: { key: VendorNavKey; label: string; icon: ReactNode }[] = [
    { key: "sales", label: "Sales", icon: <Receipt size={20} /> },
    { key: "products", label: "Product Master", icon: <Pill size={20} /> },
    { key: "purchase", label: "Purchase Orders", icon: <PackagePlus size={20} /> },
    { key: "masters", label: "Suppliers", icon: <Building2 size={20} /> },
    { key: "manufacturers", label: "Manufacturers", icon: <Factory size={20} /> },
    { key: "reports", label: "Reports", icon: <FileText size={20} /> },
    { key: "branches", label: "Branches & Ledger", icon: <Store size={20} /> },
    { key: "alerts", label: "Stock Alerts", icon: <Bell size={20} /> },
    { key: "profile", label: "My Profile", icon: <UserRound size={20} /> },
    { key: "registration", label: "Pharmacy Details", icon: <Building2 size={20} /> },
    { key: "bankDetails", label: "Bank Details", icon: <Landmark size={20} /> },
    { key: "changePassword", label: "Change Password", icon: <KeyRound size={20} /> },
  ];

  const storeBlock = <div className="vs-store">
    <span className="vs-store-icon"><Store size={18} /></span>
    <div><strong>{meta.businessName || "Your pharmacy"}</strong>{meta.address ? <small><MapPin size={11} /> {meta.address}</small> : null}</div>
  </div>;

  return <div className="vs-page" ref={barRef}>
    <header className="vs-header">
      <div className="vs-top">
        <button aria-label="Open menu" className="vs-hamburger" onClick={() => setMoreOpen(true)} type="button"><Menu size={22} /></button>
        <Link aria-label="Medby home" className="vs-logo" href="/" onClick={(event) => { event.preventDefault(); onBack(); }}><BrandLogo /></Link>
        <div className="vs-store-desktop">{storeBlock}</div>
        <form className="vs-search" onSubmit={(event) => { event.preventDefault(); setSearchNote(true); }} role="search">
          <input aria-label="Search orders, products, customers" onChange={() => setSearchNote(false)} placeholder="Search orders, products, customers..." type="search" />
          <button aria-label="Search" type="submit"><Search size={18} /></button>
          {searchNote && <span className="vs-search-note" role="status">Global search is not connected yet. Use search inside Orders or Product Master.</span>}
        </form>
        <div className="vs-actions">
          <button aria-label={`Notifications${meta.unreadNotifications ? `, ${meta.unreadNotifications} unread` : ""}`} className="vs-bell" onClick={() => choose("alerts")} type="button">
            <Bell size={21} />{meta.unreadNotifications ? <i>{meta.unreadNotifications > 99 ? "99+" : meta.unreadNotifications}</i> : null}
          </button>
          <div className="vs-account">
            <button aria-expanded={accountOpen} aria-haspopup="menu" className="vs-account-btn" onClick={() => { setOpenMenu(null); setAccountOpen((open) => !open); }} type="button">
              <span className="vs-avatar">{initials}</span>
              <span className="vs-account-text"><strong>{userName}</strong><small>Store Owner</small></span>
              <ChevronDown size={16} />
            </button>
            {accountOpen && <div className="vs-menu vs-menu-right" role="menu">
              <button onClick={() => choose("profile")} role="menuitem" type="button"><UserRound size={ICON} /> My Profile</button>
              <button onClick={() => choose("registration")} role="menuitem" type="button"><Building2 size={ICON} /> Pharmacy Details</button>
              <button onClick={() => choose("bankDetails")} role="menuitem" type="button"><Landmark size={ICON} /> Bank Details</button>
              <button onClick={() => choose("changePassword")} role="menuitem" type="button"><KeyRound size={ICON} /> Change Password</button>
              {onSignOut && <button className="danger" onClick={onSignOut} role="menuitem" type="button"><LogOut size={ICON} /> Log out</button>}
            </div>}
          </div>
        </div>
      </div>
      <div className="vs-store-mobile">{storeBlock}</div>
      <nav aria-label="Vendor navigation" className="vs-nav">
        <span className="vs-portal-pill"><LayoutGrid size={ICON} /> Vendor Portal</span>
        {nav.map((item) => <div className="vs-nav-item" key={item.label}>
          <button
            aria-current={isActive(item) ? "page" : undefined}
            aria-expanded={item.children ? openMenu === item.label : undefined}
            className={isActive(item) ? "active" : ""}
            onClick={(event) => {
              if (!item.children) { choose(item.key); return; }
              const rect = event.currentTarget.getBoundingClientRect();
              setMenuPos({ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - 248)) });
              setAccountOpen(false);
              setOpenMenu(openMenu === item.label ? null : item.label);
            }}
            type="button"
          >{item.icon}<span>{item.label}</span>{item.badge ? <i className="vs-badge">{item.badge}</i> : null}{item.children ? <ChevronDown size={14} /> : null}</button>
          {item.children && openMenu === item.label && <div className="vs-menu vs-menu-fixed" role="menu" style={{ top: menuPos.top, left: menuPos.left }}>
            {item.children.map((child) => <button className={active === child.key ? "active" : ""} key={child.key} onClick={() => choose(child.key)} role="menuitem" type="button">{child.icon} {child.label}</button>)}
          </div>}
        </div>)}
      </nav>
      {inventoryKeys.includes(active) && <nav aria-label="Inventory navigation" className="vs-subnav">
        {([["products", "Product Master", <Pill key="p" size={ICON} />], ["inventory", "Stock Entry", <Boxes key="i" size={ICON} />], ["purchase", "Purchase Orders", <PackagePlus key="o" size={ICON} />], ["masters", "Suppliers", <Building2 key="s" size={ICON} />], ["manufacturers", "Manufacturers", <Factory key="m" size={ICON} />]] as [VendorNavKey, string, ReactNode][]).map(([key, label, icon]) =>
          <button aria-current={active === key ? "page" : undefined} className={active === key ? "active" : ""} key={key} onClick={() => choose(key)} type="button">{icon}<span>{label}</span></button>)}
      </nav>}
    </header>

    <main className="vs-main">{children}</main>

    <nav aria-label="Vendor mobile navigation" className="vs-bottom">
      {([["overview", "Home", <Home key="h" size={21} />], ["orders", "Orders", <ShoppingBag key="o" size={21} />], ["prescriptions", "Prescriptions", <ShieldCheck key="p" size={21} />], ["inventory", "Inventory", <Boxes key="i" size={21} />]] as [VendorNavKey, string, ReactNode][]).map(([key, label, icon]) =>
        <button aria-current={(key === "inventory" ? inventoryKeys.includes(active) : active === key) ? "page" : undefined} className={(key === "inventory" ? inventoryKeys.includes(active) : active === key) ? "active" : ""} key={key} onClick={() => choose(key)} type="button">
          <span className="vs-bottom-icon">{icon}{key === "prescriptions" && meta.pendingPrescriptions ? <i className="vs-badge">{meta.pendingPrescriptions}</i> : null}</span><span>{label}</span>
        </button>)}
      <button aria-expanded={moreOpen} onClick={() => setMoreOpen(true)} type="button"><span className="vs-bottom-icon"><LayoutGrid size={21} /></span><span>More</span></button>
    </nav>

    {moreOpen && <div className="vs-sheet-backdrop" onClick={() => setMoreOpen(false)}>
      <div aria-label="More" aria-modal="true" className="vs-sheet" onClick={(event) => event.stopPropagation()} role="dialog">
        <div className="vs-sheet-head"><strong>More</strong><button aria-label="Close" onClick={() => setMoreOpen(false)} type="button"><X size={20} /></button></div>
        <div className="vs-sheet-grid">
          {moreItems.map((item) => <button className={active === item.key ? "active" : ""} key={item.key} onClick={() => choose(item.key)} type="button">{item.icon}<span>{item.label}</span></button>)}
          {onSignOut && <button className="danger" onClick={onSignOut} type="button"><LogOut size={20} /><span>Log out</span></button>}
        </div>
      </div>
    </div>}
  </div>;
}
