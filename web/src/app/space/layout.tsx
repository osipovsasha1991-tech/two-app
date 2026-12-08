import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Ваше пространство — TWO", robots: { index: false, follow: false } };

export default function SpaceLayout({ children }: { children: ReactNode }) { return children; }
