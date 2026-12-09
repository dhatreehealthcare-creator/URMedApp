import { PrescriptionStatusClient } from "../../prescription-status-client";

export default async function PrescriptionStatusPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const numeric = Number(id);
  return <PrescriptionStatusClient prescriptionId={Number.isInteger(numeric) && numeric > 0 ? numeric : -1} />;
}
