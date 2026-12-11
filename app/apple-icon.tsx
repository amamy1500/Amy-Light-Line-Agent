import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** The home-screen icon on iPhones: a warm bulb on the console's green. */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#0b7a53" }}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ width: 74, height: 74, borderRadius: 37, background: "#fff4c2" }} />
          <div style={{ width: 34, height: 22, marginTop: 6, borderRadius: 5, background: "#ffffff" }} />
        </div>
      </div>
    ),
    size,
  );
}
