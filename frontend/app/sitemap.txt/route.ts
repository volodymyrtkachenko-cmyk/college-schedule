import { sitemapUrls } from "../../lib/sitemapUrls";

export const revalidate = 3600;

export async function GET() {
  const urls = await sitemapUrls();
  return new Response(urls.join("\n") + "\n", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
