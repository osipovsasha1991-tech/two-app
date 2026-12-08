import { ImageResponse } from "next/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 112, background: "#29483a", color: "#f7f5ef", fontFamily: "Georgia", fontSize: 190, letterSpacing: -16 }}>
      TWO<span style={{ color: "#c5a96f" }}>.</span>
    </div>,
    { ...size }
  );
}
