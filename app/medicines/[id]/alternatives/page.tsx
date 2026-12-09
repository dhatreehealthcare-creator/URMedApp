import { MedicineAlternativesClient } from "../../../medicine-alternatives-client";

export default async function MedicineAlternativesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ pincode?: string }>;
}) {
  const { id } = await params;
  const resolvedSearch = await searchParams;
  const numericId = Number(id);
  const initialPincode = /^\d{6}$/.test(resolvedSearch?.pincode ?? "") ? String(resolvedSearch.pincode) : "";
  return <MedicineAlternativesClient initialPincode={initialPincode} productId={Number.isInteger(numericId) ? numericId : 0} />;
}
