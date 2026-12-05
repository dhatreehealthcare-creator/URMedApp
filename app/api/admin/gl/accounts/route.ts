import { getD1 } from "../../../../../db/d1";
import { requireAdminProfile } from "../../../../../lib/admin-access";
import {
  createChartOfAccount,
  listChartOfAccounts,
  seedDefaultChartOfAccounts,
  setChartOfAccountStatus,
  type ControlSubledger,
  type CoaScope,
  type NormalBalance,
} from "../../../../../lib/chart-of-accounts";
import { glErrorResponse, glJson, parsePositiveInt } from "../../../../../lib/gl-route";

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const url = new URL(request.url);
    const scopeParam = (url.searchParams.get("scope")?.trim() || "all") as "vendor" | "platform" | "all";
    const activeOnly = url.searchParams.get("activeOnly") === "true";
    const includeGroups = url.searchParams.get("includeGroups") !== "false";
    const accounts = await listChartOfAccounts(getD1(), {
      entityScope: scopeParam,
      activeOnly,
      includeGroups,
    });
    return glJson({ accounts });
  } catch (error) {
    return glErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = (await request.json()) as Record<string, unknown>;
    const action = String(body.action ?? "create").trim();
    const requestId = request.headers.get("cf-ray") ?? "";
    const db = getD1();

    if (action === "seed_defaults") {
      const seeded = await seedDefaultChartOfAccounts(db);
      return glJson({ seeded: true, ...seeded });
    }
    if (action === "set_status") {
      const accountId = parsePositiveInt(String(body.accountId ?? ""), "accountId");
      if (typeof body.active !== "boolean") {
        return glJson({ error: "active boolean is required" }, 400);
      }
      const account = await setChartOfAccountStatus({
        db,
        actorProfileId: profile.id,
        accountId,
        active: body.active,
        reason: String(body.reason ?? ""),
        requestId,
      });
      return glJson({ account });
    }
    if (action !== "create") {
      return glJson({ error: "Chart of Accounts action is invalid" }, 400);
    }

    const account = await createChartOfAccount({
      db,
      actorProfileId: profile.id,
      code: String(body.code ?? ""),
      parentCode: String(body.parentCode ?? ""),
      name: String(body.name ?? ""),
      subType: String(body.subType ?? ""),
      entityScope: String(body.entityScope ?? "") as CoaScope,
      normalBalance: body.normalBalance ? (String(body.normalBalance) as NormalBalance) : undefined,
      controlSubledger: body.controlSubledger ? (String(body.controlSubledger) as ControlSubledger) : "",
      requestId,
    });
    return glJson({ account }, 201);
  } catch (error) {
    return glErrorResponse(error);
  }
}
