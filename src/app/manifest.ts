import type { MetadataRoute } from "next";

import icon from "@/app/icon.png";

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
        src: icon.src,
        sizes: "512x512",
        type: "image/png",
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
