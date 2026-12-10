import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { istDateString } from "../../../../lib/date-controls";
import { nearExpiryEnd } from "../../../../lib/expiry-window";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { ALERT_SETTING_CATEGORIES, loadAlertSettings, saveAlertSetting, type AlertSetting } from "../../../../lib/vendor-alert-settings";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";
import { generateVendorInventoryAlerts } from "../../../../lib/vendor-inventory-alerts";
import {
  StockAlertsError, loadExpiryBatches, loadReminders, loadStockSummary, loadZeroStock, parseStockAlertsQuery,
} from "../../../../lib/vendor-stock-alerts";

const headers = { "Cache-Control": "private, no-store" };

async function mayManage(request: Request, profile: Awaited<ReturnType<typeof requireVendorPermission>>["profile"]) {
  try {
    await requireVendorPermission(request, "inventory.write", { profile });
    return true;
  } catch (error) {
    if (error instanceof Response && error.status === 403) return false;
    throw error;
  }
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.read");
    const canManage = await mayManage(request, profile);
    const parameters = new URL(request.url).searchParams;
    const view = parameters.get("view") ?? "near";
    if (view !== "near" && view !== "zero" && view !== "reminders") throw new StockAlertsError("Unknown view");
    const query = parseStockAlertsQuery(parameters);
    const branchParameter = parameters.get("branchId") ?? "";
    const requestedBranchId = branchParameter && branchParameter !== "all" ? Number(branchParameter) : null;
    const today = istDateString();

    const body = await withDomainDb(async (db) => {
      // Rejects a branch that is not this pharmacy's, or not the staff member's.
      const context = await resolveVendorBranchContext(db, { vendorId, actorProfileId: profile.id, requestedBranchId });
      const branchId = context.staffBranchId ?? requestedBranchId;
      const defaultBranch = context.branches.find((branch) => branch.isDefault) ?? context.branches[0];
      const scope = { vendorId, branchId, defaultBranchId: defaultBranch?.id ?? context.activeBranchId };
      const settings = await loadAlertSettings(db, vendorId);

      if (view === "reminders") {
        const reminders = await loadReminders(db, scope, today, new Date().toISOString());
        return { canManage, settings, reminders: { nearExpiry: settings.nearExpiry ? reminders.nearExpiry : [], zeroStock: settings.zeroStock ? reminders.zeroStock : [] } };
      }

      const [summary, list, zeroPreview] = await Promise.all([
        loadStockSummary(db, scope, today),
        view === "near" ? loadExpiryBatches(db, scope, today, query) : loadZeroStock(db, scope, today, query),
        view === "near" ? loadZeroStock(db, scope, today, { ...query, search: "", page: 1, pageSize: 5 }) : null,
      ]);
      return {
        today, windowEnd: nearExpiryEnd(today), canManage, settings, summary, ...list,
        zeroPreview: zeroPreview?.rows ?? [],
        branches: context.branches.map((branch) => ({ id: branch.id, name: branch.name })),
        branchId, canViewAllBranches: context.staffBranchId === null,
      };
    });
    return Response.json(body, { headers });
  } catch (error) {
    if (error instanceof StockAlertsError) return Response.json({ error: error.message }, { status: error.status, headers });
    return errorResponse(error);
  }
}

/** Reminder switches, and an on-demand run of the same generator the daily schedule uses. */
export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.write");
    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const requestId = request.headers.get("cf-ray") ?? "";

    if (body.action === "setting") {
      const setting = String(body.setting ?? "") as AlertSetting;
      if (!Object.hasOwn(ALERT_SETTING_CATEGORIES, setting) || typeof body.enabled !== "boolean") throw new StockAlertsError("Choose a reminder and on or off");
      const settings = await withDomainDb((db) => saveAlertSetting(db, { vendorId, actorProfileId: profile.id, setting, enabled: body.enabled as boolean, requestId }));
      return Response.json({ settings }, { headers });
    }
    if (body.action === "check") {
      const result = await withDomainDb((db) => generateVendorInventoryAlerts({ db, processingDate: istDateString(), vendorId, limit: 500 }));
      return Response.json({ generated: result.generated, resolved: result.resolved }, { headers });
    }
    throw new StockAlertsError("Unknown action");
  } catch (error) {
    if (error instanceof StockAlertsError) return Response.json({ error: error.message }, { status: error.status, headers });
    return errorResponse(error);
  }
}
