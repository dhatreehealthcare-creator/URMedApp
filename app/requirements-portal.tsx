"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BellRing,
  Building2,
  CalendarClock,
  CheckCircle2,
  Database,
  Factory,
  FileText,
  History,
  Landmark,
  LayoutDashboard,
  Boxes,
  LockKeyhole,
  LogOut,
  MailCheck,
  MapPin,
  MoreHorizontal,
  PackagePlus,
  Pill,
  ReceiptIndianRupee,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Store,
  UserRound,
} from "lucide-react";
import { LiveMarketplace } from "./live-marketplace";
import { AuthPanel } from "./auth-panel";
import { CustomerAddressBook } from "./customer-address-book";
import type { WorkspaceProfile } from "../lib/role-access";
import { BrandLogo } from "./brand-logo";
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
import { VendorSetup } from "./vendor-setup";
import { VendorOrderQueue } from "./vendor-order-queue";
import { VendorAccountScreen } from "./vendor-account-screen";
import { NotificationPreferences } from "./notification-preferences";
import { VendorPrescriptionDashboard } from "./vendor-prescription-dashboard";
import { VendorDashboard } from "./vendor-dashboard";
import { VendorInventory } from "./vendor-inventory";
import { VendorReports } from "./vendor-reports";
import { VendorCompliance } from "./vendor-compliance";
import { AdminRegistrationList } from "./admin-registration-list";
import { AdminStoreMap } from "./admin-store-map";
import { AdminOperationalReports } from "./admin-operational-reports";
import { ProcurementCenter } from "./procurement-center";
import { RefillCenter } from "./refill-center";
import { AdminOperationsCenter, CustomerSafetyCenter } from "./operations-centers";
import { VendorPosScreen } from "./vendor-pos-screen";
import { VendorSalesReports } from "./vendor-sales-reports";
import { AdminCodCustodyCenter } from "./admin-cod-custody-center";
import { AdminRazorpaySettlementCenter } from "./admin-razorpay-settlement-center";
import { authenticatedFetch } from "./marketplace-client";
import { ProductMaster } from "./product-master";
import { CustomerOrderHistory } from "./customer-order-history";
import { PrescriptionCenter } from "./prescription-center";
import { VendorBranchManager } from "./vendor-branch-manager";
import { StockReminderPopup, VendorStockAlerts, type StockAlertTab } from "./vendor-stock-alerts";
import { ManufacturerMaster } from "./manufacturer-master";
import { VendorRegistrationStatus } from "./vendor-registration-status";
import type { CustomerReorderRequest } from "../lib/customer-order-history";
import { parseCustomerPortalIntent, parseCustomerPrescriptionIntent } from "../lib/storefront-navigation";

type PortalRole = "vendor" | "customer" | "admin";
type VendorSection = "overview" | "registration" | "profile" | "branches" | "prescriptions" | "orders" | "inventory" | "sales" | "purchase" | "products" | "masters" | "manufacturers" | "reports" | "bankDetails" | "changePassword" | "alerts" | "orderDetail" | "salesReports" | "registrationStatus";
type CustomerSection = "account" | "orders" | "prescriptions" | "history" | "reminders" | "addresses" | "changePassword";
type AdminSection = "overview" | "architecture" | "registrations" | "categories" | "accounts" | "cod_custody" | "razorpay_settlements" | "reports";

const portalNavigation = {
  vendor: [
    ["overview", "Dashboard", LayoutDashboard], ["registration", "Registration & login", MailCheck], ["profile", "Profile & bank", UserRound],
    ["branches", "Branches & stock ledger", Store],
    ["prescriptions", "Prescriptions", ShieldCheck],
    ["orders", "Online orders", ShoppingBag], ["inventory", "Inventory", Boxes], ["sales", "Offline sales", ReceiptIndianRupee], ["purchase", "Add stock / PO upload", PackagePlus],
    ["products", "Product master", Pill], ["masters", "Suppliers & manufacturers", Building2], ["reports", "Reports & reminders", FileText],
  ],
  customer: [
    ["account", "Registration & login", UserRound], ["orders", "Place an order", ShoppingBag], ["prescriptions", "Prescriptions & upload", FileText], ["history", "Purchase history", History], ["reminders", "Refill reminders", BellRing],
  ],
  admin: [
    ["overview", "Admin overview", LayoutDashboard], ["architecture", "Database foundation", Database], ["registrations", "Store registrations", Store], ["categories", "Product categories", Pill],
    ["accounts", "Ledgers & expenses", Landmark], ["cod_custody", "COD custody & remittance", ReceiptIndianRupee], ["razorpay_settlements", "Razorpay settlements & MDR", Landmark], ["reports", "Operational reports", FileText],
  ],
} as const;

// Flat vendor sidebar nav — matches the 13-item flat list confirmed across all three
// 04_Complete_Reference_Boards images (no collapsible groups for the vendor role).
// "masters" (Suppliers) and "manufacturers" are two distinct sections: Suppliers stays on
// ProcurementCenter's local, pharmacy-private supplier directory; Manufacturers routes to
// the real governed ManufacturerMaster (new/rename/merge workflow, already used inside
// Product Master) instead of ProcurementCenter's now-removed duplicate manufacturer pane.
// See VENDOR-DECISIONS-AND-BLOCKERS.md B21.
const vendorFlatNav: { section: VendorSection; label: string; icon: typeof LayoutDashboard }[] = [
  { section: "overview", label: "Dashboard", icon: LayoutDashboard },
  { section: "orders", label: "Orders", icon: ShoppingBag },
  { section: "sales", label: "Sales (Offline)", icon: ReceiptIndianRupee },
  { section: "prescriptions", label: "Prescription Review", icon: ShieldCheck },
  { section: "inventory", label: "Stock Entry", icon: Boxes },
  { section: "purchase", label: "Purchase Orders", icon: PackagePlus },
  { section: "products", label: "Product Master", icon: Pill },
  { section: "masters", label: "Suppliers (Stockist)", icon: Building2 },
  { section: "manufacturers", label: "Manufacturers", icon: Factory },
  { section: "reports", label: "Reports", icon: FileText },
  { section: "alerts", label: "Alerts", icon: AlertTriangle },
  { section: "profile", label: "Profile", icon: UserRound },
  { section: "bankDetails", label: "Bank Details", icon: Landmark },
  { section: "changePassword", label: "Change Password", icon: LockKeyhole },
];

// The ~5-item set shown in the 05_Mobile_References bottom tab bar (Dashboard / Orders /
// Prescriptions / Inventory / More). Everything else collapses into the "More" sheet on
// narrow widths only — desktop keeps the full flat list. See VENDOR-DECISIONS-AND-BLOCKERS.md B14.
const vendorMobilePrimarySections: VendorSection[] = ["overview", "orders", "prescriptions", "inventory"];

// Flat customer account-sidebar nav — matches the mockup's account-sidebar layout EXACTLY:
// My Account / My Purchases / My Addresses / Pill Reminders / Change Password / Logout (6
// rows, white/light theme, avatar header). Shopping (search/cart) and prescription upload are
// NOT in this sidebar per the mockup — they live on the main storefront (homepage search,
// "Upload Prescription" CTA, header Cart link), all of which already deep-link into this same
// shell via `?section=orders` / `?section=prescriptions` (see parseCustomerPortalIntent), so
// removing them from this list does not remove the features, only this entry point to them.
// See CUSTOMER-UI-DECISIONS-AND-BLOCKERS.md B4 and the 2026-12-09 parity-correction notes.
const customerFlatNav: { section: CustomerSection; label: string; icon: typeof LayoutDashboard }[] = [
  { section: "account", label: "My Account", icon: UserRound },
  { section: "history", label: "My Purchases", icon: History },
  { section: "addresses", label: "My Addresses", icon: MapPin },
  { section: "reminders", label: "Pill Reminders", icon: BellRing },
  { section: "changePassword", label: "Change Password", icon: LockKeyhole },
];

function ReportsView() {
  return <VendorReports />;
}

function CustomerPortal({ section, guestMode = false, onProfileChange }: { section: CustomerSection; guestMode?: boolean; onProfileChange?: (profile: WorkspaceProfile | null) => void }) {
  if (section === "account") {
    if (guestMode) {
      return <div className="portal-stack cs-guest"><AuthPanel onProfileChange={onProfileChange} role="customer" /></div>;
    }
    return <div className="portal-stack"><section className="portal-panel"><div className="portal-panel-heading"><div><span className="portal-kicker">YOUR ACCOUNT</span><h2>Account details</h2><p>Your orders, purchase history, saved addresses, and reminders are all kept private to this account.</p></div><ShieldCheck size={22} /></div><div className="portal-note"><CheckCircle2 size={18} /><span><strong>You&apos;re signed in</strong><small>Everything you order or save here is linked only to your account.</small></span></div></section><NotificationPreferences /></div>;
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

function AdminPortal({ section }: { section: AdminSection }) {
  if (section === "overview") return <div className="portal-stack"><AdminOperationsCenter mode="overview" /><RecoveredDataCard /></div>;
  if (section === "architecture") return <DatabaseArchitecture />;
  if (section === "registrations") return <div className="portal-stack"><AdminRegistrationList /><AdminStoreMap /><VendorCompliance /></div>;
  if (section === "categories") return <ProductMaster role="admin" />;
  if (section === "accounts") return <AdminOperationsCenter mode="accounts" />;
  if (section === "cod_custody") return <AdminCodCustodyCenter />;
  if (section === "razorpay_settlements") return <AdminRazorpaySettlementCenter />;
  return <AdminOperationalReports />;
}

export function RequirementsPortal({ initialRole, onBack, vendorName, onSignOut, guestMode = false, onProfileChange }: { initialRole: PortalRole; onBack: () => void; vendorName?: string; onSignOut?: () => void; guestMode?: boolean; onProfileChange?: (profile: WorkspaceProfile | null) => void }) {
  const role = initialRole;
  const [vendorSection, setVendorSection] = useState<VendorSection>(initialRole === "vendor" ? "overview" : "overview");
  const [vendorMoreOpen, setVendorMoreOpen] = useState(false);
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
  const [customerReorder, setCustomerReorder] = useState<CustomerReorderRequest | null>(null);
  const [initialAddInventoryId, setInitialAddInventoryId] = useState<number>(0);
  const [adminSection, setAdminSection] = useState<AdminSection>("overview");
  useEffect(() => {
    if (role !== "customer") return;
    const intent = parseCustomerPortalIntent(window.location.search);
    if (intent.openOrders) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCustomerSection("orders");
    } else if (parseCustomerPrescriptionIntent(window.location.search)) {
      setCustomerSection("prescriptions");
    }
    if (intent.addInventoryId) {
      setInitialAddInventoryId(intent.addInventoryId);
    }
  }, [role]);
  const section = role === "vendor" ? vendorSection : role === "customer" ? customerSection : adminSection;
  const setSection = (value: string) => { if (role === "vendor") setVendorSection(value as VendorSection); else if (role === "customer") setCustomerSection(value as CustomerSection); else setAdminSection(value as AdminSection); };
  const roleTitle = role === "vendor" ? "Vendor workspace" : role === "customer" ? "Customer account" : "Medby administration";
  let content: React.ReactNode;
  if (role === "vendor") {
    content = vendorSection === "registrationStatus" ? <VendorRegistrationStatus embedded onOpenBank={() => setVendorSection("bankDetails")} /> : vendorSection === "overview" ? <VendorDashboard businessName={vendorName} onNavigate={(key) => setVendorSection(key)} onSummary={handleVendorSummary} /> : vendorSection === "registration" ? <VendorSetup registrationMode /> : vendorSection === "profile" || vendorSection === "bankDetails" || vendorSection === "changePassword" ? <VendorAccountScreen initialTab={vendorSection === "bankDetails" ? "bank" : vendorSection === "changePassword" ? "password" : "profile"} key={vendorSection} /> : vendorSection === "branches" ? <VendorBranchManager /> : vendorSection === "prescriptions" ? <VendorPrescriptionDashboard /> : vendorSection === "orders" ? <VendorOrdersScreen onCreateOfflineSale={() => setVendorSection("sales")} onViewOfflineSale={() => setVendorSection("sales")} onViewOrder={(id, tab) => { setVendorOrderDetail({ id, tab: tab ?? "details" }); setVendorSection("orderDetail"); }} /> : vendorSection === "orderDetail" ? <VendorOrderDetailScreen initialTab={vendorOrderDetail?.tab} key={vendorOrderDetail?.id} onBack={() => setVendorSection("orders")} orderId={vendorOrderDetail?.id ?? 0} /> : vendorSection === "inventory" ? <VendorInventoryScreen onOpenProductMaster={() => setVendorSection("products")} /> : vendorSection === "sales" ? <VendorPosScreen onOpenReports={() => setVendorSection("salesReports")} /> : vendorSection === "salesReports" ? <VendorSalesReports onOpenPos={() => setVendorSection("sales")} onOpenProducts={() => setVendorSection("products")} onViewOrder={(id) => { setVendorOrderDetail({ id, tab: "details" }); setVendorSection("orderDetail"); }} /> : vendorSection === "purchase" ? <VendorPurchasesScreen onOpenSuppliers={() => setVendorSection("masters")} /> : vendorSection === "products" ? <VendorProductMasterScreen initialSearch={productSearch} key={productSearch} onOpenManufacturers={() => setVendorSection("manufacturers")} onOpenStockEntry={() => setVendorSection("inventory")} /> : vendorSection === "masters" ? <VendorSuppliersScreen /> : vendorSection === "manufacturers" ? <VendorManufacturersScreen /> : vendorSection === "alerts" ? <VendorStockAlerts initialTab={stockAlertTab.tab} key={stockAlertTab.visit} onOpenProduct={(name) => { setProductSearch(name); setVendorSection("products"); }} /> : <ReportsView />;
  } else if (role === "customer") {
    if (guestMode && customerSection !== "account" && customerSection !== "orders") {
      content = <CustomerSignInRequired onSignIn={() => setCustomerSection("account")} />;
    } else if (customerSection === "orders") {
      content = <LiveMarketplace initialAddInventoryId={initialAddInventoryId} onInitialAddConsumed={() => setInitialAddInventoryId(0)} onReorderPrepared={() => setCustomerReorder(null)} onRequireLogin={guestMode ? () => setCustomerSection("account") : undefined} onViewOrder={() => setCustomerSection("history")} reorderRequest={customerReorder} role="customer" />;
    } else if (customerSection === "prescriptions") content = <PrescriptionCenter role="customer" />;
    else if (customerSection === "history") content = <CustomerOrderHistory onReorder={(request) => { setCustomerReorder(request); setCustomerSection("orders"); }} />;
    else content = <CustomerPortal guestMode={guestMode} onProfileChange={onProfileChange} section={customerSection} />;
  }
  else content = <AdminPortal section={adminSection} />;

  const darkSidebar = role === "vendor";
  const cleanHeader = role === "vendor" || role === "customer";
  const isVendor = role === "vendor";
  const isCustomer = role === "customer";
  const customerDisplayName = guestMode ? "Guest" : vendorName ?? "Customer";
  const customerInitials = customerDisplayName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "U";

  if (isVendor) {
    const shellKey = (vendorSection === "orderDetail" ? "orders" : vendorSection === "salesReports" ? "sales" : vendorSection) as import("./vendor-portal-shell").VendorNavKey;
    return <VendorPortalShell
      active={shellKey}
      meta={vendorMeta}
      onBack={onBack}
      onSelect={(key) => setVendorSection(key)}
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
      orders: ["Place an order", "Search a pharmacy and order."],
      prescriptions: ["Prescriptions", "Upload and track your prescriptions."],
    };
    const [pageTitle, pageSubtitle] = customerTitles[customerSection];
    const navIcons = { account: <UserRound size={19} />, history: <History size={19} />, addresses: <MapPin size={19} />, reminders: <BellRing size={19} />, changePassword: <LockKeyhole size={19} /> } as const;
    return <CustomerAccountShell
      active={customerSection}
      displayName={customerDisplayName}
      guestMode={guestMode}
      items={customerFlatNav.map((item) => ({ key: item.section, label: item.label, hint: "", icon: navIcons[item.section as keyof typeof navIcons] }))}
      onSelect={(key) => setCustomerSection(key as CustomerSection)}
      onSignOut={onSignOut}
      subtitle={pageSubtitle}
      title={pageTitle}
    >{content}</CustomerAccountShell>;
  }

  return <main className="requirements-shell">
    <aside className={isVendor ? `requirements-sidebar vendor-sidebar vendor-portal-shell${vendorMoreOpen ? " vendor-portal-shell--more-open" : ""}` : isCustomer ? "requirements-sidebar customer-sidebar" : darkSidebar ? "requirements-sidebar vendor-sidebar" : "requirements-sidebar"}>
      <button className="brand sidebar-brand" aria-label="Medby home" onClick={onBack} type="button"><BrandLogo onDark={darkSidebar} /></button>
      {role === "admin" && <div className="portal-role-card"><span><ShieldCheck size={18} /></span><div><small>Current workspace</small><strong>{roleTitle}</strong></div></div>}
      {isCustomer && !guestMode && <div className="customer-sidebar-identity"><span className="customer-sidebar-avatar">{customerInitials}</span><strong>{customerDisplayName}</strong></div>}
      <nav className="requirements-nav">{isVendor ? <>
        {vendorFlatNav.map((item) => { const active = vendorSection === item.section; const Icon = item.icon; const primary = vendorMobilePrimarySections.includes(item.section); return <button className={`${active ? "active" : ""}${primary ? " vendor-nav-primary" : ""}`} key={item.section} onClick={() => { setVendorSection(item.section); setVendorMoreOpen(false); }} type="button"><Icon size={17} /><span>{item.label}</span></button>; })}
        <button aria-expanded={vendorMoreOpen} className={`vendor-nav-more${vendorMoreOpen ? " active" : ""}`} onClick={() => setVendorMoreOpen((open) => !open)} type="button"><MoreHorizontal size={17} /><span>More</span></button>
      </> : isCustomer ? <>
        {customerFlatNav.map((item) => { const active = customerSection === item.section; const Icon = item.icon; return <button className={active ? "active" : ""} key={item.section} onClick={() => setCustomerSection(item.section)} type="button"><Icon size={17} /><span>{item.label}</span></button>; })}
        {!guestMode && onSignOut && <button onClick={onSignOut} type="button"><LogOut size={17} /><span>Logout</span></button>}
      </> : portalNavigation[role].map(([key, label, Icon]) => <button className={section === key ? "active" : ""} key={key} onClick={() => setSection(key)} type="button"><Icon size={17} /><span>{label}</span></button>)}</nav>
      {role === "admin" && <button className="back-marketplace" onClick={onBack} type="button"><ArrowLeft size={17} /> Back to marketplace</button>}
    </aside>
    <section className={isVendor ? "requirements-main vendor-portal-main" : "requirements-main"}>
      {cleanHeader ? (
        <header className={isVendor ? "vendor-main-header vendor-portal-header" : isCustomer ? "vendor-main-header customer-portal-header" : "vendor-main-header"}>
          {isVendor && <span className="vendor-portal-header-brand"><BrandLogo onDark={false} /></span>}
          {isVendor && <label className="vendor-header-search"><Search size={15} /><input aria-label="Search orders, products, customers" placeholder="Search orders, products, customers…" type="search" /></label>}
          {!isCustomer && <span className="vendor-main-header-name">{role === "vendor" ? vendorName ?? "Vendor" : guestMode ? "Guest" : vendorName ?? "Customer"}</span>}
          <span className="vendor-main-header-spacer" />
          <button aria-label="Notifications" type="button"><BellRing size={18} /></button>
          {isCustomer && guestMode ? (
            <button className="guest-login-link" onClick={() => setCustomerSection("account")} type="button"><UserRound size={16} /> Login / Sign up</button>
          ) : (
            <button aria-label="Sign out" className="vendor-main-header-avatar" onClick={onSignOut} type="button"><UserRound size={18} /></button>
          )}
        </header>
      ) : (
        <header className="requirements-header"><div><span className="portal-kicker">{role.toUpperCase()} MODULE</span><h1>{roleTitle}</h1><p>Medby Pharmacy & Medicine Delivery</p></div><div><button aria-label="Notifications" type="button"><BellRing size={18} /></button><button type="button"><UserRound size={18} /> {role === "admin" ? "AD" : "CU"}</button></div></header>
      )}
      {content}
    </section>
  </main>;
}
