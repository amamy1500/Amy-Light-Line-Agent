import type { MetadataRoute } from "next";

/** "Add to Home Screen": Lightline opens like an app, straight to the calls list (2026-12-11). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Lightline",
    short_name: "Lightline",
    description: "Every caller answered, every lead kept.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#f6f7f9",
    theme_color: "#0b7a53",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
