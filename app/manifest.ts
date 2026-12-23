import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return { id: "/", name: "Вместе — семейный бюджет", short_name: "Вместе", description: "Спокойно о деньгах. Семейный бюджет.", start_url: "/", scope: "/", lang: "ru", display: "standalone", background_color: "#142921", theme_color: "#142921",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ] };
}
