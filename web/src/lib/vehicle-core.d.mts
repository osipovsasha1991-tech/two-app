export type VehiclePolicy = { startDate: string; endDate: string; cost: number | null };
export type VehicleDraft = {
  make: string;
  model: string;
  scope: "personal" | "couple";
  osago: VehiclePolicy | null;
  kasko: VehiclePolicy | null;
  service: { date: string; cost: number | null } | null;
};
export type Vehicle = VehicleDraft & { id: string; revision: number; isOwner: boolean };
export const vehicleFields: string;
export const vehicleSelect: string;
export function normalizeVehicle(input: unknown): VehicleDraft;
export function buildVehicleEvents(rows: Record<string, unknown>[], rangeStart: Date | string, rangeEnd: Date | string):
  Array<Record<string, unknown> & { id: string; startsAt: string; title: string; category: "vehicle"; automatic: true }>;
