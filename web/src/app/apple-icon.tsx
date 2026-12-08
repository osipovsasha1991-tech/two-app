import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 38, background: "#29483a", color: "#f7f5ef", fontFamily: "Georgia", fontSize: 66, letterSpacing: -6 }}>
      TWO<span style={{ color: "#c5a96f" }}>.</span>
    </div>,
    { ...size }
  );
}
