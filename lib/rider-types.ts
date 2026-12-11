// Shared with the browser, so this file must not import anything that touches the database.
export const VEHICLE_TYPES = ["bike", "scooter", "car", "van"] as const;

export type Rider = {
  agentId: number; name: string; email: string; phone: string; vehicleType: string; vehicleNumber: string;
  active: boolean; signedIn: boolean; availabilityStatus: string; openDeliveries: number;
};
