import type { Metadata } from "next";
import { SchedulePageClient } from "../components/SchedulePageClient";
import { SITE_URL } from "../lib/site";
import { fetchDirectoryForSsr } from "../lib/ssrApi";

export const revalidate = 300; // Revalidate directory data for SEO every 5 minutes

const title = "Розклад занять ДФКР — групи та викладачі";
const description =
  "Розклад занять Дніпровського фахового коледжу радіоелектроніки. Оберіть групу або викладача, щоб побачити час пар, аудиторії та заміни на тиждень.";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: SITE_URL + "/" },
  openGraph: {
    title,
    description,
    url: `${SITE_URL}/`,
    type: "website",
    locale: "uk_UA",
    siteName: "Розклад ДФКР",
    images: ["/og-image.png"],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: ["/og-image.png"],
  },
};

export default async function HomePage() {
  const { groups, teachers } = await fetchDirectoryForSsr();
  return (
    <SchedulePageClient
      initialGroups={groups}
      initialTeachers={teachers}
      ssrNowIso={new Date().toISOString()}
    />
  );
}
