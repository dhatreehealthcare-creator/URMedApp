import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { matchCatalogMedicinesForVendor } from "../../../../../lib/medicine-matching";
import { cleanText } from "../../../../../lib/product-master";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

export async function POST(request: Request) {
  try {
    await requireVendorPermission(request, "inventory.read");
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return Response.json({ error: "Request body is required" }, { status: 400 });
    }

    const query = cleanText(body.query, 180);
    const brandName = cleanText(body.brandName, 180);
    const genericName = cleanText(body.genericName, 180);
    const composition = cleanText(body.composition, 240);
    const strength = cleanText(body.strength, 60);
    const packSize = cleanText(body.packSize, 60);
    const dosageForm = cleanText(body.dosageForm, 80);
    const unitsPerPack = body.unitsPerPack !== undefined ? Number(body.unitsPerPack) : undefined;
    const limit = body.limit !== undefined ? Number(body.limit) : 8;
    const confirmProductId = body.confirmProductId !== undefined ? Number(body.confirmProductId) : null;

    if (!query && !brandName && !genericName && !composition) {
      return Response.json(
        { error: "Provide query, brandName, genericName, or composition to search the medicine catalogue" },
        { status: 400 },
      );
    }
    if (confirmProductId !== null && (!Number.isInteger(confirmProductId) || confirmProductId < 1)) {
      return Response.json({ error: "confirmProductId must be a valid product identifier" }, { status: 400 });
    }

    const result = await withDomainDb((conn) =>
      matchCatalogMedicinesForVendor(conn, {
        query,
        brandName,
        genericName,
        composition,
        strength,
        packSize,
        dosageForm,
        unitsPerPack: Number.isInteger(unitsPerPack) && (unitsPerPack ?? 0) > 0 ? unitsPerPack : undefined,
        limit,
      }),
    );

    const confirmedCandidate =
      confirmProductId !== null
        ? result.candidates.find((c) => c.productId === confirmProductId) ?? null
        : null;
    if (confirmProductId !== null && !confirmedCandidate) {
      return Response.json(
        { error: "Confirmed productId does not match any active candidate for this lookup" },
        { status: 409 },
      );
    }

    return Response.json(
      {
        ...result,
        confirmedProductId: confirmedCandidate?.productId ?? null,
        selectedCandidate: confirmedCandidate,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
