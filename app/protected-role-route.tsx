"use client";

import { useCallback, useState } from "react";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { isRoleSessionAuthorized, isWorkspaceRoleAuthorized, type WorkspaceProfile, type WorkspaceRole } from "../lib/role-access";
import { AuthPanel, signOutCurrentSession } from "./auth-panel";
import { BrandLogo } from "./brand-logo";
import { DeliveryOperationsCenter, type RiderView } from "./delivery-workspace";
import { RequirementsPortal } from "./requirements-portal";
import { VendorSetup } from "./vendor-setup";

const workspaceLabels: Record<WorkspaceRole, string> = {
  vendor: "Vendor workspace",
  customer: "Customer account",
  admin: "Medby administration",
  delivery: "Delivery workspace",
};

export function ProtectedRoleRoute({ role }: { role: WorkspaceRole }) {
  const [profile, setProfile] = useState<WorkspaceProfile | null>(null);
  const [riderView, setRiderView] = useState<RiderView>("deliveries");
  const sessionAuthorized = isRoleSessionAuthorized(profile, role);
  const authorized = isWorkspaceRoleAuthorized(profile, role);
  const updateProfile = useCallback((nextProfile: WorkspaceProfile | null) => {
    setProfile(isRoleSessionAuthorized(nextProfile, role) ? nextProfile : null);
  }, [role]);

  const guestCustomer = role === "customer" && !sessionAuthorized;
  const needsOnboardingOrDashboard = authorized || (sessionAuthorized && role === "vendor") || guestCustomer;
  const unifiedDashboard = role !== "delivery" && authorized;
  const handleSignOut = useCallback(async () => {
    await signOutCurrentSession();
    setProfile(null);
  }, []);
  const sessionSection = unifiedDashboard || guestCustomer ? (
    <AuthPanel hidden onProfileChange={updateProfile} role={role} />
  ) : (
    <section className={`protected-session ${authorized ? "authenticated" : ""}`}>
      <div className="protected-session-heading">
        {role === "vendor" && <Link className="protected-session-brand" href="/" aria-label="Medby home"><BrandLogo /></Link>}
        <Link href="/"><ArrowLeft size={16} /> Marketplace</Link>
        {!sessionAuthorized && <div><span><ShieldCheck size={18} /></span><div><small>PROTECTED WORKSPACE</small><h1>{workspaceLabels[role]}</h1><p>Sign in with an active {role} account. Other account roles cannot open this workspace.</p></div></div>}
        {sessionAuthorized && role === "vendor" && !authorized && <div><span><ShieldCheck size={18} /></span><div><small>RESTRICTED ONBOARDING</small><h1>Complete vendor verification</h1><p>{profile?.vendorAccessStatus === "review_pending" ? "Your verified registration is under administrator review. Pharmacy operations remain locked until approval." : "Verify both identity factors and submit the pharmacy registration before operational access is enabled."}</p></div></div>}
        {sessionAuthorized && role === "customer" && !authorized && <div><span><ShieldCheck size={18} /></span><div><small>RESTRICTED ONBOARDING</small><h1>Complete customer verification</h1><p>Verify both the account email and required mobile OTP on the same email/password account before customer ordering and account operations are enabled.</p></div></div>}
      </div>
      <AuthPanel role={role} onProfileChange={updateProfile} />
    </section>
  );

  if (!needsOnboardingOrDashboard) {
    return <main className={`protected-route protected-route-${role}`}>{sessionSection}</main>;
  }

  // A signed-in rider sees the sign-in card (name, sign out) only on the Account tab.
  return <div className={`protected-route protected-route-${role}`} data-rider-view={role === "delivery" && authorized ? riderView : undefined}>
    {sessionSection}
    {sessionAuthorized && role === "vendor" && !authorized && <main className="vendor-onboarding-route-main"><VendorSetup registrationMode /></main>}
    {(authorized || guestCustomer) && (role === "delivery"
      ? <main className="delivery-route-main"><DeliveryOperationsCenter onViewChange={setRiderView} view={riderView} /></main>
      : <RequirementsPortal
          guestMode={guestCustomer}
          initialRole={role}
          onBack={() => window.location.assign("/")}
          onProfileChange={guestCustomer ? updateProfile : undefined}
          onSignOut={handleSignOut}
          vendorName={role === "vendor" ? profile?.name ?? "Vendor" : role === "customer" ? profile?.name ?? "Customer" : profile?.name || "Admin"}
        />)}
  </div>;
}
