"use client";

import { createContext, type ReactNode } from "react";

export type DeviceEvent = {
  title: string;
  occurrenceStart: string;
  occurrenceEnd?: string | null;
  allDay: boolean;
};

export const MobileShellContext = createContext<{
  tabIcons: Record<string, ReactNode>;
  settings: ReactNode;
  loading: ReactNode;
  refresh: Record<string, number>;
} | null>(null);

export type DeviceActions = {
  uploadImage(url: string, fields: Record<string, string>, file: File, options: {
    onProgress: (percent: number) => void;
    onXhr?: (request: Pick<XMLHttpRequest, "abort">) => void;
  }): Promise<void>;
  pickPhotos(source: "camera" | "gallery"): Promise<File[]>;
  addToCalendar(event: DeviceEvent): Promise<void>;
  sharePhoto(path: string, title: string): Promise<void>;
  uploadAttachment(bookingId: string, file: File): Promise<void>;
};

// The web app keeps its existing browser actions without a provider.
export const DeviceActionsContext = createContext<DeviceActions | null>(null);
