import { SITE_URL } from "./site";
import { toTeacherSlug } from "./slug";
import { fetchDirectoryForSsr } from "./ssrApi";

const publicPaths = ["/", "/bells", "/groups", "/teachers", "/educational-process", "/statistics", "/atlas"];

export async function sitemapUrls(): Promise<string[]> {
  const { groups, teachers } = await fetchDirectoryForSsr(3600);
  const urls = new Set(publicPaths.map(path => SITE_URL + path));
  for (const group of groups) {
    const name = group.name?.trim();
    if (name) urls.add(SITE_URL + "/group/" + encodeURIComponent(name));
  }
  for (const teacher of teachers) {
    const slug = toTeacherSlug(teacher.name);
    if (slug && slug !== "teacher") urls.add(SITE_URL + "/teacher/" + slug);
  }
  return Array.from(urls);
}
