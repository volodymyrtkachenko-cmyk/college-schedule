import { SITE_URL } from "./site";
import { toTeacherSlug } from "./slug";
import { fetchDirectoryForSsr } from "./ssrApi";
import { publicPaths } from "./onboarding";

export async function sitemapUrls(): Promise<string[]> {
  const { groups, teachers } = await fetchDirectoryForSsr(3600);
  const urls = new Set(publicPaths.map(path => SITE_URL + path));
  const baseSize = urls.size;
  for (const group of groups) {
    const name = group.name?.trim();
    if (name && name !== "." && name !== "..") urls.add(SITE_URL + "/group/" + encodeURIComponent(name));
  }
  const withGroups = urls.size;
  for (const teacher of teachers) {
    const slug = toTeacherSlug(teacher.name);
    if (slug && slug !== "teacher") urls.add(SITE_URL + "/teacher/" + slug);
  }
  // The shared SSR helper returns [] on upstream failure. Fail revalidation so
  // Next keeps serving the last complete sitemap instead of dropping a directory.
  if (withGroups === baseSize || urls.size === withGroups) {
    const missing = withGroups === baseSize ? "groups" : "teachers";
    throw new Error(`Incomplete sitemap: no public ${missing}`);
  }
  return Array.from(urls);
}
