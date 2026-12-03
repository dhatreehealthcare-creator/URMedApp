import { withDomainDb } from "../../../db/runtime";
import { errorResponse, requireLocalProfile } from "../../../lib/auth-server";
import {
  notificationPreferenceSettings,
  NotificationPreferenceError,
  updateNotificationPreference,
} from "../../../lib/notification-preferences";

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer", "vendor"], { allowIncompleteVendor: true });
    const settings = await withDomainDb((db) => notificationPreferenceSettings(db, profile.id));
    return Response.json(settings, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof NotificationPreferenceError) return Response.json({ error: error.message }, { status: error.status });
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer", "vendor"], { allowIncompleteVendor: true });
    const body = await request.json() as Record<string, unknown>;
    const result = await withDomainDb((db) =>
      updateNotificationPreference({
        db,
        profileId: profile.id,
        emailVerified: profile.emailVerified,
        category: body.category,
        inAppEnabled: body.inAppEnabled,
        emailEnabled: body.emailEnabled,
        smsEnabled: body.smsEnabled,
        timeZone: body.timeZone,
        expectedVersion: body.version,
        requestId: request.headers.get("cf-ray") ?? "",
      }),
    );
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof NotificationPreferenceError) return Response.json({ error: error.message }, { status: error.status });
    return errorResponse(error);
  }
}
