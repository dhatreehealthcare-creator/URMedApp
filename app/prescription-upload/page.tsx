import { PrescriptionUploadClient } from "../prescription-upload-client";

export default async function PrescriptionUploadPage({ searchParams }: { searchParams: Promise<{ vendorId?: string }> }) {
  const params = await searchParams;
  const vendorId = Number(params?.vendorId);
  return <PrescriptionUploadClient initialVendorId={Number.isInteger(vendorId) && vendorId > 0 ? vendorId : 0} />;
}
