"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  BellRing,
  Building2,
  CalendarClock,
  CheckCircle2,
  Database,
  History,
  LayoutDashboard,
  LockKeyhole,
  MapPin,
  Pill,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { AuthPanel } from "./auth-panel";
import { CustomerAddressBook } from "./customer-address-book";
import type { WorkspaceProfile } from "../lib/role-access";
import { AdminPortalShell, type AdminPendingCounts, type AdminSearchScope, type AdminSection } from "./admin-portal-shell";
import { AdminDashboard } from "./admin-dashboard";
import { CustomerAccountShell } from "./customer-account-shell";
import { VendorPortalShell, type VendorShellMeta } from "./vendor-portal-shell";
import { VendorOrdersScreen } from "./vendor-orders-screen";
import { VendorOrderDetailScreen } from "./vendor-order-detail-screen";
import { VendorInventoryScreen } from "./vendor-inventory-screen";
import { VendorProductMasterScreen } from "./vendor-product-master-screen";
import { VendorPurchasesScreen } from "./vendor-purchases-screen";
import { VendorSuppliersScreen } from "./vendor-suppliers-screen";
import { VendorManufacturersScreen } from "./vendor-manufacturers-screen";
import type { DashboardSummary } from "./vendor-dashboard";
import { VendorAccountScreen } from "./vendor-account-screen";
import { NotificationPreferences } from "./notification-preferences";
import { VendorPrescriptionDashboard } from "./vendor-prescription-dashboard";
import { VendorDashboard } from "./vendor-dashboard";
import { VendorCompliance } from "./vendor-compliance";
import { AdminRegistrationList, type RegistrationRole } from "./admin-registration-list";
import { AdminProductCategories } from "./admin-product-categories";
import { AdminStoreLedgers } from "./admin-store-ledgers";
import { AdminStockReports } from "./admin-stock-reports";
import { AdminSalesReports } from "./admin-sales-reports";
import { AdminExpenses } from "./admin-expenses";
import { AdminBalanceSheet } from "./admin-balance-sheet";
import { AdminRegisteredStores } from "./admin-registered-stores";
import { AdminHomeDelivery } from "./admin-home-delivery";
import { RefillCenter } from "./refill-center";
import { AdminRiders } from "./admin-riders";
import { DeleteMyAccount } from "./delete-my-account";
import { AdminOperationsCenter, CustomerSafetyCenter } from "./operations-centers";
import { VendorPosScreen } from "./vendor-pos-screen";
import { VendorSalesReports } from "./vendor-sales-reports";
import { AdminCodCustodyCenter } from "./admin-cod-custody-center";
import { AdminRazorpaySettlementCenter } from "./admin-razorpay-settlement-center";
import { authenticatedFetch } from "./marketplace-client";
import { ProductMaster } from "./product-master";
import { CustomerOrderHistory } from "./customer-order-history";
import { VendorBranchManager } from "./vendor-branch-manager";
import { StockReminderPopup, VendorStockAlerts, type StockAlertTab } from "./vendor-stock-alerts";
import { VendorRegistrationStatus } from "./vendor-registration-status";
import { reorderIntoCart } from "../lib/storefront-cart-actions";
import { customerAccountIntent, type CustomerAccountSection } from "../lib/storefront-navigation";

type PortalRole = "vendor" | "customer" | "admin";
type VendorSection = "overview" | "registration" | "profile" | "branches" | "prescriptions" | "orders" | "inventory" | "sales" | "purchase" | "products" | "masters" | "manufacturers" | "reports" | "bankDetails" | "changePassword" | "alerts" | "orderDetail" | "salesReports" | "registrationStatus";
type CustomerSection = CustomerAccountSection;
// Customer account sidebar. Shopping, cart and prescriptions are separate storefront pages.
const customerFlatNav: { section: CustomerSection; label: string; icon: typeof LayoutDashboard }[] = [
  { section: "account", label: "My Account", icon: UserRound },
  { section: "history", label: "My Purchases", icon: History },
  { section: "addresses", label: "My Addresses", icon: MapPin },
  { section: "reminders", label: "Pill Reminders", icon: BellRing },
  { section: "changePassword", label: "Change Password", icon: LockKeyhole },
];

function CustomerPortal({ section, guestMode = false, onProfileChange }: { section: CustomerSection; guestMode?: boolean; onProfileChange?: (profile: WorkspaceProfile | null) => void }) {
  if (section === "account") {
    if (guestMode) {
      return <div className="portal-stack cs-guest"><AuthPanel onProfileChange={onProfileChange} role="customer" /></div>;
    }
    return <div className="portal-stack"><section className="portal-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">YOUR ACCOUNT</span><h2>Account details</h2><p>Your orders, purchase history, saved addresses, and reminders are all kept private to this account.</p></div><ShieldCheck size={22} /></div><div className="portal-note"><CheckCircle2 size={18} /><span><strong>You&apos;re signed in</strong><small>Everything you order or save here is linked only to your account.</small></span></div></section><NotificationPreferences /><DeleteMyAccount /></div>;
  }
  if (section === "addresses") {
    return <div className="portal-stack"><section className="portal-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">MY ADDRESSES</span><h2>Saved delivery addresses</h2><p>Manage the addresses used for home delivery. Your default address is pre-selected at checkout.</p></div><MapPin size={22} /></div><CustomerAddressBook onIdentity={() => {}} onSelect={() => {}} /></section></div>;
  }
  if (section === "changePassword") {
    return <div className="portal-stack"><section className="portal-panel"><div className="portal-panel-heading compact"><div><span className="portal-kicker">ACCOUNT SECURITY</span><h2>Change password</h2><p>Medby changes your password through a secure email link, the same one used for &quot;Forgot password&quot; at login.</p></div><LockKeyhole size={21} /></div><a className="portal-primary wide" href="/customer/forgot-password">Send password reset link</a></section></div>;
  }
  return <div className="portal-stack"><RefillCenter /><CustomerSafetyCenter /></div>;
}

function CustomerSignInRequired({ onSignIn }: { onSignIn: () => void }) {
  return <div className="portal-stack"><section className="portal-panel guest-locked"><div className="portal-panel-heading"><div><span className="portal-kicker">SIGN IN REQUIRED</span><h2>Sign in to continue</h2><p>Create an account or log in to see this.</p></div><ShieldCheck size={22} /></div><button className="portal-outline" onClick={onSignIn} type="button">Go to login</button></section></div>;
}

type RecoveryPayload = {
  counts: { products: number; customers: number; categories: number; manufacturers: number };
  audit: Array<{ entity: string; sourceRows: number; importedRows: number; rejectedRows: number; notes: string }>;
  customers: Array<{ legacyId: number; name: string; email: string; mobile: string; registeredAt: string | null }>;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  identityPolicy: {
    credentialAuthority: "supabase_auth";
    liveProfileAuthority: "account_profiles";
    recoveredCustomerClassification: "admin_only_reference";
    recoveredCustomersCanAuthenticate: false;
    automaticLinking: false;
    linkingStatus: "not_implemented";
  };
  security: { legacyPasswordsImported: boolean; recoveredRecordsCanAuthenticate: boolean; customerAccess: string; automaticLinking: boolean };
};

function RecoveredDataCard() {
  const [data, setData] = useState<RecoveryPayload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const load = useCallback(async (nextPage: number, nextSearch: string) => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: "20" });
      if (nextSearch.trim()) params.set("q", nextSearch.trim());
      const response = await authenticatedFetch(`/api/admin/recovery?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 401 ? "Administrator authentication is required to view recovered customers." : "Recovery database is unavailable.");
      setData(await response.json() as RecoveryPayload);
      setPage(nextPage);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Recovery database is unavailable.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(1, "");
  }, [load]);

  return <section className="portal-panel recovered-data-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">RECOVERED SQL BACKUP</span><h2>Migration control centre</h2><p>Verified import totals from the February 2025 URMED database backup.</p></div><button className="portal-outline" onClick={() => void load(page, search)} type="button"><RefreshCw size={15} /> Refresh</button></div>
    {loading && <div className="recovery-loading"><span className="catalogue-loader" /> Reading the secured Medby database…</div>}
    {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>Protected data unavailable</strong><small>{error}</small></span></div>}
    {data && <><div className="recovery-counts"><article><Database size={20} /><span><small>Recovered products</small><strong>{data.counts.products.toLocaleString("en-IN")}</strong></span></article><article><UserRound size={20} /><span><small>Legacy references</small><strong>{data.counts.customers}</strong></span></article><article><Building2 size={20} /><span><small>Manufacturers</small><strong>{data.counts.manufacturers.toLocaleString("en-IN")}</strong></span></article><article><Pill size={20} /><span><small>Categories</small><strong>{data.counts.categories}</strong></span></article></div>
      <div className="recovery-grid"><div><h3>Legacy customer archive</h3><p className="secure-recovery-note"><ShieldCheck size={16} /> Reference only: these records cannot sign in and are not automatically linked by email or phone. Live customer identity comes from account profiles.</p><form className="portal-form-grid one" onSubmit={(event) => { event.preventDefault(); void load(1, search); }}><label className="portal-field"><span>Search the archive</span><input onChange={(event) => setSearch(event.target.value)} placeholder="Name, email, or mobile" value={search}/></label><button className="portal-outline" type="submit">Search</button></form><div className="recovered-customers">{data.customers.map((customer) => <article key={customer.legacyId}><span>{customer.name.slice(0, 2).toUpperCase()}</span><div><strong>{customer.name}</strong><small>{customer.email} · {customer.mobile}</small><em>Registered {customer.registeredAt?.slice(0, 10) || "date unavailable"} · No live account link</em></div></article>)}</div><div className="pagination-controls"><button disabled={data.pagination.page<=1} onClick={() => void load(data.pagination.page-1,search)} type="button">Previous</button><span>Page {data.pagination.page} of {data.pagination.totalPages} · {data.pagination.total} records</span><button disabled={data.pagination.page>=data.pagination.totalPages} onClick={() => void load(data.pagination.page+1,search)} type="button">Next</button></div></div><div><h3>Import audit</h3><div className="migration-audit">{data.audit.map((row) => <article key={row.entity}><div><strong>{row.entity}</strong><span>{row.importedRows.toLocaleString("en-IN")} imported</span></div><small>{row.sourceRows.toLocaleString("en-IN")} source · {row.rejectedRows.toLocaleString("en-IN")} rejected</small><p>{row.notes}</p></article>)}</div></div></div></>}
  </section>;
}

type ArchitecturePayload = {
  totals: { tables: number; views: number; safeguards: number; modulesReady: number; modules: number };
  modules: Array<{ name: string; ready: boolean; readyObjects: number; totalObjects: number; objects: readonly string[] }>;
  preservedData: { products: number; verifiedCustomers: number; legacyPasswordsImported: boolean };
  phase: string;
};

function DatabaseArchitecture() {
  const [data, setData] = useState<ArchitecturePayload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await authenticatedFetch("/api/admin/architecture", { cache: "no-store" });
      const payload = await response.json() as ArchitecturePayload & { error?: string };
      if (!response.ok) throw new Error(payload.error || "Database architecture status is unavailable");
      setData(payload);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Database architecture status is unavailable");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, []);
  return <div className="portal-stack">
    <section className="portal-panel architecture-hero"><div className="portal-panel-heading"><div><span className="portal-kicker">DATABASE FOUNDATION</span><h2>Production data architecture</h2><p>The recovered catalogue remains intact while compliance, pharmacy operations and audit controls are added around it.</p></div><button className="portal-outline" onClick={() => void load()} type="button"><RefreshCw size={15} /> Verify foundation</button></div>
      {loading && <div className="recovery-loading"><span className="catalogue-loader" /> Verifying the database foundation…</div>}
      {error && <div className="recovery-error"><AlertTriangle size={18} /><span><strong>Protected status unavailable</strong><small>{error}</small></span></div>}
      {data && <><div className="recovery-counts architecture-counts"><article><Database size={20} /><span><small>Operational tables</small><strong>{data.totals.tables}</strong></span></article><article><ShieldCheck size={20} /><span><small>Safety views</small><strong>{data.totals.views}</strong></span></article><article><LockKeyhole size={20} /><span><small>Immutable safeguards</small><strong>{data.totals.safeguards}</strong></span></article><article><CheckCircle2 size={20} /><span><small>Data modules ready</small><strong>{data.totals.modulesReady}/{data.totals.modules}</strong></span></article></div>
        <div className="architecture-preserved"><ShieldCheck size={18} /><div><strong>Recovered information preserved</strong><small>{data.preservedData.products.toLocaleString("en-IN")} products and {data.preservedData.verifiedCustomers} verified customers remain available. Legacy passwords remain excluded.</small></div><span>{data.phase}</span></div>
        <div className="architecture-grid">{data.modules.map((module) => <article key={module.name}><span className={module.ready ? "ready" : "building"}>{module.ready ? <CheckCircle2 size={17} /> : <CalendarClock size={17} />}</span><div><strong>{module.name}</strong><small>{module.readyObjects} of {module.totalObjects} database objects verified</small><p>{module.objects.map((object) => object.replaceAll("_", " ")).join(" · ")}</p></div><em>{module.ready ? "Ready" : "Building"}</em></article>)}</div>
      </>}
    </section>
  </div>;
}

/** What an admin page was opened with: a header search term or a report filter. */
type AdminView = { section: AdminSection; query?: string; filter?: string; visit: number };

type RegistrationSection = "registrations" | "vendor_registrations" | "customer_registrations";
const isRegistrationSection = (section: AdminSection): section is RegistrationSection =>
  section === "registrations" || section === "vendor_registrations" || section === "customer_registrations";

const adminTitles: Record<Exclude<AdminSection, "overview" | "categories" | "stores" | "accounts" | "stock_reports" | "sales_reports" | "expense_reports" | "balance_sheet" | "delivery" | RegistrationSection>, string> = {
  vendor_approvals: "Vendor approvals", products: "Product master & approvals",
  cod_custody: "COD custody & remittance", razorpay_settlements: "Razorpay settlements & MDR",
  delivery_assign: "Assign delivery riders", riders: "Delivery riders", settings: "System & email", architecture: "Database & archive",
};

function AdminPortal({ view }: { view: Omit<AdminView, "visit"> }) {
  const { section, query } = view;
  if (section === "vendor_approvals") return <VendorCompliance />;
  if (section === "products") return <ProductMaster role="admin" initialQuery={query} />;
  if (section === "cod_custody") return <AdminCodCustodyCenter />;
  if (section === "razorpay_settlements") return <AdminRazorpaySettlementCenter />;
  if (section === "delivery_assign") return <AdminOperationsCenter mode="delivery" />;
  if (section === "riders") return <AdminRiders />;
  if (section === "settings") return <AdminOperationsCenter mode="system" />;
  return <div className="portal-stack"><DatabaseArchitecture /><RecoveredDataCard /></div>;
}

function AdminWorkspace({ onBack, onSignOut, userName }: { onBack: () => void; onSignOut?: () => void; userName: string }) {
  const [view, setView] = useState<AdminView>({ section: "overview", visit: 0 });
  const [pending, setPending] = useState<AdminPendingCounts | null>(null);
  // Each visit remounts the page, so a new search or filter is applied.
  const open = (section: AdminSection, extra: { query?: string; filter?: string } = {}) => setView((current) => ({ section, ...extra, visit: current.visit + 1 }));
  const search = (scope: AdminSearchScope, query: string) => open(scope, { query });
  // Changing category stays on the page, so the other filters are kept.
  // "All", delivery and admin accounts share one section; the filter remembers which.
  const showRole = (role: RegistrationRole) => setView((current) => ({
    ...current,
    section: role === "vendor" ? "vendor_registrations" : role === "customer" ? "customer_registrations" : "registrations",
    filter: role,
  }));
  const registrationRole: RegistrationRole = view.section === "vendor_registrations" ? "vendor" : view.section === "customer_registrations" ? "customer"
    : view.filter === "delivery" || view.filter === "admin" ? view.filter : "all";
  return <AdminPortalShell active={view.section} onBack={onBack} onSearch={search} onSelect={(section) => open(section)} onSignOut={onSignOut} pending={pending} userName={userName}>
    {view.section === "overview"
      ? <AdminDashboard key={view.visit} onOpen={(section, filter) => open(section, { filter })} onPending={setPending} />
      : view.section === "stores"
        ? <AdminRegisteredStores initialQuery={view.query} key={view.visit} onHome={() => open("overview")} />
      : view.section === "stock_reports"
        ? <AdminStockReports initialStatus={view.filter} key={view.visit} onHome={() => open("overview")} />
      : view.section === "sales_reports"
        ? <AdminSalesReports key={view.visit} onHome={() => open("overview")} />
      : view.section === "expense_reports"
        ? <AdminExpenses key={view.visit} onHome={() => open("overview")} />
      : view.section === "delivery"
        ? <AdminHomeDelivery initialQuery={view.query} key={view.visit} onHome={() => open("overview")} />
      : view.section === "balance_sheet"
        ? <AdminBalanceSheet key={view.visit} onHome={() => open("overview")} />
      : view.section === "accounts"
        ? <AdminStoreLedgers key={view.visit} onHome={() => open("overview")} />
      : view.section === "categories"
        ? <AdminProductCategories key={view.visit} onHome={() => open("overview")} />
      : isRegistrationSection(view.section)
        ? <AdminRegistrationList initialQuery={view.query} key={view.visit} onHome={() => open("overview")} onOpenStore={(name) => open("stores", { query: name })} onRoleChange={showRole} role={registrationRole} />
        : <div className="portal-stack" key={view.visit}><h1 style={{ margin: 0, fontSize: "var(--fs-h3)", fontWeight: 800 }}>{adminTitles[view.section]}</h1><AdminPortal view={{ ...view, section: view.section }} /></div>}
  </AdminPortalShell>;
}

export function RequirementsPortal({ initialRole, onBack, vendorName, onSignOut, guestMode = false, onProfileChange }: { initialRole: PortalRole; onBack: () => void; vendorName?: string; onSignOut?: () => void; guestMode?: boolean; onProfileChange?: (profile: WorkspaceProfile | null) => void }) {
  const role = initialRole;
  const [vendorSection, setVendorSection] = useState<VendorSection>(initialRole === "vendor" ? "overview" : "overview");
  const [vendorOrderDetail, setVendorOrderDetail] = useState<{ id: number; tab: "details" | "prescription" } | null>(null);
  const [stockAlertTab, setStockAlertTab] = useState<{ tab: StockAlertTab; visit: number }>({ tab: "near", visit: 0 });
  const [productSearch, setProductSearch] = useState("");
  const [vendorMeta, setVendorMeta] = useState<VendorShellMeta>({});
  const handleVendorSummary = useCallback((summary: DashboardSummary) => setVendorMeta((current) => ({ ...current, ...summary })), []);
  useEffect(() => {
    if (initialRole !== "vendor") return;
    let active = true;
    void authenticatedFetch("/api/vendor/notifications?limit=1", { cache: "no-store" })
      .then(async (response) => (response.ok ? await response.json() as { unreadCount?: number } : null))
      .then((payload) => { if (active && payload) setVendorMeta((current) => ({ ...current, unreadNotifications: payload.unreadCount ?? 0 })); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [initialRole]);
  const [customerSection, setCustomerSection] = useState<CustomerSection>("account");
  const searchParams = useSearchParams();
  // The address bar decides which account section is open, so header links work from anywhere.
  useEffect(() => {
    if (role !== "customer") return;
    const intent = customerAccountIntent(`?${searchParams.toString()}`);
    if (intent.redirect) { window.location.replace(intent.redirect); return; }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCustomerSection(intent.section ?? "account");
  }, [role, searchParams]);
  const openCustomerSection = (key: CustomerSection) => {
    setCustomerSection(key);
    window.history.replaceState({}, "", key === "account" ? "/customer" : `/customer?section=${key}`);
  };
  let content: React.ReactNode = null;
  if (role === "vendor") {
    content = vendorSection === "registrationStatus" || vendorSection === "registration" ? <VendorRegistrationStatus embedded onOpenBank={() => setVendorSection("bankDetails")} /> : vendorSection === "overview" ? <VendorDashboard businessName={vendorName} onNavigate={(key) => setVendorSection(key)} onSummary={handleVendorSummary} /> : vendorSection === "profile" || vendorSection === "bankDetails" || vendorSection === "changePassword" ? <VendorAccountScreen initialTab={vendorSection === "bankDetails" ? "bank" : vendorSection === "changePassword" ? "password" : "profile"} key={vendorSection} /> : vendorSection === "branches" ? <VendorBranchManager /> : vendorSection === "prescriptions" ? <VendorPrescriptionDashboard /> : vendorSection === "orders" ? <VendorOrdersScreen onCreateOfflineSale={() => setVendorSection("sales")} onViewOfflineSale={() => setVendorSection("sales")} onViewOrder={(id, tab) => { setVendorOrderDetail({ id, tab: tab ?? "details" }); setVendorSection("orderDetail"); }} /> : vendorSection === "orderDetail" ? <VendorOrderDetailScreen initialTab={vendorOrderDetail?.tab} key={vendorOrderDetail?.id} onBack={() => setVendorSection("orders")} orderId={vendorOrderDetail?.id ?? 0} /> : vendorSection === "inventory" ? <VendorInventoryScreen onOpenProductMaster={() => setVendorSection("products")} /> : vendorSection === "sales" ? <VendorPosScreen onOpenReports={() => setVendorSection("salesReports")} /> : vendorSection === "salesReports" || vendorSection === "reports" ? <VendorSalesReports onOpenPos={() => setVendorSection("sales")} onOpenProducts={() => setVendorSection("products")} onViewOrder={(id) => { setVendorOrderDetail({ id, tab: "details" }); setVendorSection("orderDetail"); }} /> : vendorSection === "purchase" ? <VendorPurchasesScreen onOpenSuppliers={() => setVendorSection("masters")} /> : vendorSection === "products" ? <VendorProductMasterScreen initialSearch={productSearch} key={productSearch} onOpenManufacturers={() => setVendorSection("manufacturers")} onOpenStockEntry={() => setVendorSection("inventory")} /> : vendorSection === "masters" ? <VendorSuppliersScreen /> : vendorSection === "manufacturers" ? <VendorManufacturersScreen /> : vendorSection === "alerts" ? <VendorStockAlerts initialTab={stockAlertTab.tab} key={stockAlertTab.visit} onOpenProduct={(name) => { setProductSearch(name); setVendorSection("products"); }} /> : null;
  } else if (role === "customer") {
    if (guestMode && customerSection !== "account") {
      content = <CustomerSignInRequired onSignIn={() => openCustomerSection("account")} />;
    } else if (customerSection === "history") {
      content = <CustomerOrderHistory onReorder={(request) => { void reorderIntoCart(request).then((added) => window.location.assign(added ? "/cart" : `/search?q=${encodeURIComponent(request.productName)}`)); }} />;
    } else content = <CustomerPortal guestMode={guestMode} onProfileChange={onProfileChange} section={customerSection} />;
  }

  const isVendor = role === "vendor";
  const isCustomer = role === "customer";
  const customerDisplayName = guestMode ? "Guest" : vendorName ?? "Customer";

  if (isVendor) {
    const shellKey = (vendorSection === "orderDetail" ? "orders" : vendorSection === "salesReports" ? "reports" : vendorSection === "registration" ? "registrationStatus" : vendorSection) as import("./vendor-portal-shell").VendorNavKey;
    return <VendorPortalShell
      active={shellKey}
      meta={vendorMeta}
      onBack={onBack}
      onSearch={(term) => { setProductSearch(term); setVendorSection("products"); }}
      onSelect={(key) => { if (key === "products") setProductSearch(""); setVendorSection(key); }}
      onSignOut={onSignOut}
      userName={vendorName ?? "Vendor"}
    >{content}  <StockReminderPopup onReview={(tab) => { setStockAlertTab((current) => ({ tab, visit: current.visit + 1 })); setVendorSection("alerts"); }} />
    </VendorPortalShell>;
  }

  if (isCustomer) {
    const customerTitles: Record<CustomerSection, [string, string]> = {
      account: [guestMode ? "Sign in or create an account" : "My Account", guestMode ? "Save addresses, track orders and get refill reminders. Your cart stays exactly as it is." : "Your profile, orders and saved details, private to this account."],
      history: ["My Purchases", "Track orders, view past purchases and reorder in a tap."],
      addresses: ["My Addresses", "Manage the delivery addresses used at checkout."],
      reminders: ["Pill Reminders", "Never miss a dose or a refill."],
      changePassword: ["Change Password", "Keep your account secure."],
    };
    const [pageTitle, pageSubtitle] = customerTitles[customerSection];
    const navIcons = { account: <UserRound size={19} />, history: <History size={19} />, addresses: <MapPin size={19} />, reminders: <BellRing size={19} />, changePassword: <LockKeyhole size={19} /> } as const;
    return <CustomerAccountShell
      active={customerSection}
      displayName={customerDisplayName}
      guestMode={guestMode}
      items={customerFlatNav.map((item) => ({ key: item.section, label: item.label, hint: "", icon: navIcons[item.section as keyof typeof navIcons] }))}
      onSelect={(key) => openCustomerSection(key as CustomerSection)}
      onSignOut={onSignOut}
      subtitle={pageSubtitle}
      title={pageTitle}
    >{content}</CustomerAccountShell>;
  }

  return <AdminWorkspace onBack={onBack} onSignOut={onSignOut} userName={vendorName ?? "Admin"} />;
}
