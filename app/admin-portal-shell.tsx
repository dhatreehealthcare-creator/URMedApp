"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft, Bell, BriefcaseMedical, ChartColumnBig, ChartLine, ChevronDown, ChevronRight, Home, LayoutGrid, LogOut, Menu, Pill, ReceiptText, Scale,
  Search, Settings, Store, Truck, UserRound, UsersRound, WalletCards, X,
} from "lucide-react";
import { BrandLogo } from "./brand-logo";
import styles from "./admin-portal.module.css";
import { useTestingSwitches } from "./use-testing-switches";

export type AdminSection =
  | "overview" | "registrations" | "vendor_registrations" | "customer_registrations" | "vendor_approvals" | "categories" | "products" | "stores" | "accounts" | "cod_custody" | "razorpay_settlements"
  | "stock_reports" | "sales_reports" | "expense_reports" | "delivery" | "delivery_assign" | "riders" | "balance_sheet" | "settings" | "architecture";
export type AdminSearchScope = "registrations" | "stores" | "products" | "delivery";
export type AdminPendingCounts = { vendorRegistrations: number; productApprovals: number; prescriptionReviews: number; lowStock: number };

type NavItem = { key: AdminSection; label: string; icon: ReactNode; children?: { key: AdminSection; label: string }[] };

const NAV: NavItem[] = [
  { key: "overview", label: "Dashboard", icon: <Home size={19} /> },
  { key: "registrations", label: "Registrations", icon: <UsersRound size={19} />, children: [
    { key: "registrations", label: "All Registrations" }, { key: "vendor_registrations", label: "Vendor Registrations" },
    { key: "customer_registrations", label: "Customer Registrations" }, { key: "vendor_approvals", label: "Vendor approvals" },
  ] },
  { key: "categories", label: "Product Categories", icon: <LayoutGrid size={19} /> },
  { key: "products", label: "Product Master", icon: <Pill size={19} /> },
  { key: "stores", label: "Registered Stores", icon: <Store size={19} /> },
  { key: "accounts", label: "Store Ledgers", icon: <ReceiptText size={19} />, children: [
    { key: "accounts", label: "Store Ledgers" }, { key: "cod_custody", label: "Cash from riders" }, { key: "razorpay_settlements", label: "Razorpay payouts" },
  ] },
  { key: "stock_reports", label: "Stock Reports", icon: <ChartColumnBig size={19} /> },
  { key: "sales_reports", label: "Sales Reports", icon: <ChartLine size={19} /> },
  { key: "expense_reports", label: "Expenses", icon: <WalletCards size={19} /> },
  { key: "delivery", label: "Home Delivery", icon: <Truck size={19} />, children: [
    { key: "delivery", label: "Delivery Report" }, { key: "delivery_assign", label: "Assign riders" }, { key: "riders", label: "Riders" },
  ] },
  { key: "balance_sheet", label: "Accounts reports", icon: <Scale size={19} /> },
  { key: "settings", label: "Settings", icon: <Settings size={19} />, children: [
    { key: "settings", label: "System and email" }, { key: "architecture", label: "Data and archive" },
  ] },
];

const SEARCH_SCOPES: { key: AdminSearchScope; label: string }[] = [
  { key: "registrations", label: "Registrations" }, { key: "stores", label: "Stores" },
  { key: "products", label: "Products" }, { key: "delivery", label: "Delivery orders" },
];

/**
 * Admin workspace frame: sidebar, header search, pending-work bell and account menu.
 * It owns layout only; the open section and its content stay with the caller.
 */
const testingNames: Record<string, string> = {
  PHONE_OPTIONAL_FOR_TESTING: "Phone number optional for pharmacies",
  ADMIN_APPROVAL_SHORTCUT_FOR_TESTING: "Admin can approve a pharmacy without documents",
};

export function AdminPortalShell({ active, onSelect, onSearch, onSignOut, onBack, userName, pending, children }: {
  active: AdminSection;
  onSelect: (section: AdminSection) => void;
  onSearch: (scope: AdminSearchScope, term: string) => void;
  onSignOut?: () => void;
  onBack: () => void;
  userName: string;
  pending: AdminPendingCounts | null;
  children: ReactNode;
}) {
  const testing = useTestingSwitches();
  const [term, setTerm] = useState("");
  const [menu, setMenu] = useState<"search" | "bell" | "account" | null>(null);
  const [expanded, setExpanded] = useState<AdminSection | null>(null);
  const [drawer, setDrawer] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); searchInput.current?.focus(); }
      if (event.key === "Escape") { setMenu(null); setDrawer(false); }
    };
    const outside = (event: MouseEvent) => { if (!(event.target as Element).closest?.("[data-menu]")) setMenu(null); };
    window.addEventListener("keydown", keys);
    document.addEventListener("mousedown", outside);
    return () => { window.removeEventListener("keydown", keys); document.removeEventListener("mousedown", outside); };
  }, []);

  const choose = (section: AdminSection) => { onSelect(section); setMenu(null); setDrawer(false); window.scrollTo({ top: 0 }); };
  const search = (scope: AdminSearchScope) => { if (!term.trim()) return; onSearch(scope, term.trim()); setMenu(null); searchInput.current?.blur(); };

  const alerts: { label: string; count: number; target: AdminSection }[] = pending ? [
    { label: "vendor registrations to review", count: pending.vendorRegistrations, target: "vendor_approvals" as const },
    { label: "products awaiting approval", count: pending.productApprovals, target: "products" as const },
    { label: "medicines low on stock", count: pending.lowStock, target: "stock_reports" as const },
  ].filter((item) => item.count > 0) : [];

  return <div className={styles.page}>
    {drawer && <button aria-label="Close menu" className={styles.backdrop} onClick={() => setDrawer(false)} type="button" />}
    <aside className={`${styles.sidebar} ${drawer ? styles.open : ""}`}>
      <div className={styles.brand}>
        <button aria-label="Medby home" onClick={onBack} type="button"><BrandLogo /></button>
        <span>Admin Portal</span>
        <button aria-label="Close menu" className={styles.drawerClose} onClick={() => setDrawer(false)} type="button"><X size={20} /></button>
      </div>
      <nav aria-label="Admin navigation" className={styles.nav}>
        {NAV.map((item) => {
          const current = item.children ? item.children.some((child) => child.key === active) : item.key === active;
          const open = item.children ? expanded === item.key || current : false;
          return <div key={item.key}>
            <button
              aria-current={current && !item.children ? "page" : undefined}
              aria-expanded={item.children ? open : undefined}
              className={current ? styles.active : ""}
              onClick={() => { if (!item.children) { choose(item.key); return; } setExpanded(item.key); choose(item.key); }}
              type="button"
            >{item.icon}<span>{item.label}</span>{item.children ? <ChevronDown className={open ? styles.flipped : ""} size={16} /> : null}</button>
            {item.children && open && <div className={styles.subnav}>
              {item.children.map((child) => <button aria-current={active === child.key ? "page" : undefined} key={child.key} onClick={() => choose(child.key)} type="button">{child.label}</button>)}
            </div>}
          </div>;
        })}
      </nav>
      <button className={styles.marketplace} onClick={onBack} type="button"><ArrowLeft size={16} /> Back to marketplace</button>
      <div aria-hidden="true" className={styles.art}><BriefcaseMedical size={64} strokeWidth={1.6} /></div>
    </aside>

    <div className={styles.column}>
      <header className={styles.topbar}>
        <button aria-label="Open menu" className={styles.hamburger} onClick={() => setDrawer(true)} type="button"><Menu size={22} /></button>
        <form className={styles.search} data-menu onSubmit={(event) => { event.preventDefault(); search("registrations"); }} role="search">
          <Search size={18} />
          <input aria-label="Search the admin portal" onChange={(event) => { setTerm(event.target.value); setMenu("search"); }} onFocus={() => setMenu("search")} placeholder="Search stores, products, orders or registrations..." ref={searchInput} value={term} />
          <kbd>Ctrl + K</kbd>
          {menu === "search" && term.trim() && <div className={styles.dropdown}>
            {SEARCH_SCOPES.map((scope) => <button key={scope.key} onClick={() => search(scope.key)} type="button"><Search size={14} /><span>Search <strong>{scope.label}</strong> for “{term.trim()}”</span></button>)}
          </div>}
        </form>
        <div className={styles.actions}>
          <div data-menu>
            <button aria-expanded={menu === "bell"} aria-label={`Notifications${alerts.length ? `, ${alerts.length} need attention` : ""}`} className={styles.bell} onClick={() => setMenu(menu === "bell" ? null : "bell")} type="button">
              <Bell size={22} />{alerts.length ? <i>{alerts.length}</i> : null}
            </button>
            {menu === "bell" && <div className={`${styles.dropdown} ${styles.dropdownRight}`}>
              <p>Needs attention</p>
              {alerts.length ? alerts.map((item) => <button key={item.target} onClick={() => choose(item.target)} type="button"><span><strong>{item.count.toLocaleString("en-IN")}</strong> {item.label}</span><ChevronRight size={14} /></button>)
                : <p className={styles.quiet}>{pending ? "Nothing is waiting for you." : "Open the dashboard to load alerts."}</p>}
            </div>}
          </div>
          <div className={styles.account} data-menu>
            <button aria-expanded={menu === "account"} aria-label="Account menu" onClick={() => setMenu(menu === "account" ? null : "account")} type="button">
              <span className={styles.avatar}><UserRound size={22} /></span><strong>{userName}</strong><ChevronDown size={16} />
            </button>
            {menu === "account" && <div className={`${styles.dropdown} ${styles.dropdownRight}`}>
              <button onClick={onBack} type="button"><ArrowLeft size={15} /><span>Back to marketplace</span></button>
              {onSignOut && <button onClick={onSignOut} type="button"><LogOut size={15} /><span>Log out</span></button>}
            </div>}
          </div>
        </div>
      </header>
      <main className={styles.main}>{testing.length > 0 && <div className={styles.testingBanner} role="status"><strong>Testing mode is on.</strong> {testing.map((name) => testingNames[name] ?? name).join(" · ")}. Turn these off before launch.</div>}{children}</main>
    </div>
  </div>;
}
