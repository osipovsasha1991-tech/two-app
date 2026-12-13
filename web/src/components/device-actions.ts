"use client";

import { createContext } from "react";

export type DeviceEvent = {
  title: string;
  occurrenceStart: string;
  occurrenceEnd?: string | null;
  allDay: boolean;
};

export type DeviceActions = {
  addToCalendar(event: DeviceEvent): Promise<void>;
  sharePhoto(path: string, title: string): Promise<void>;
  uploadAttachment(bookingId: string, file: File): Promise<void>;
};

// The web app keeps its existing browser actions without a provider.
export const DeviceActionsContext = createContext<DeviceActions | null>(null);
