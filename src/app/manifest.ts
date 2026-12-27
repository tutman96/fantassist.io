import type { MetadataRoute } from "next";

const BACKGROUND = "#050713";

export default function manifest(): MetadataRoute.Manifest {
  const name = process.env.NEXT_PUBLIC_VERCEL_ENV === "local" ? "Fantassist - Dev" : "Fantassist";

  return {
    name,
    short_name: name,
    description: "A local-first virtual tabletop built for physical, in-person play.",
    start_url: "/",
    display: "standalone",
    theme_color: BACKGROUND,
    background_color: BACKGROUND,
    icons: [
      {
        src: "/pwa/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/pwa/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/pwa/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "Campaigns",
        short_name: "Campaigns",
        url: "/campaigns",
      },
    ],
  };
}
