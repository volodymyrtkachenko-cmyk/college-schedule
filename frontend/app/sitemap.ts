import type { MetadataRoute } from "next";
import { sitemapUrls } from "../lib/sitemapUrls";

export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Only include lastModified when the source provides a real change timestamp.
  return (await sitemapUrls()).map(url => ({ url }));
}
