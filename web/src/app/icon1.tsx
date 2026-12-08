import { ImageResponse } from "next/og";

export const size = { width: 192, height: 192 };
export const contentType = "image/png";

export default function Icon192() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 42, background: "#29483a", color: "#f7f5ef", fontFamily: "Georgia", fontSize: 72, letterSpacing: -6 }}>
      TWO<span style={{ color: "#c5a96f" }}>.</span>
    </div>,
    { ...size }
  );
}
