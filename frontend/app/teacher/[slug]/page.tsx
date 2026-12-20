import { PublicWeek } from "../../../components/schedule/PublicWeek";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { SchedulePageClient } from "../../../components/SchedulePageClient";
import { serializeJsonLd, SITE_URL } from "../../../lib/site";
import { getMondayCalendarIso } from "../../../lib/calendarDate";
import { formatKyivDateIso, getKyivInitialWeekAnchor } from "../../../lib/date";
import { findTeacherBySlug, toTeacherSlug } from "../../../lib/slug";
import {
  fetchDirectoryForSsr,
  fetchScheduleWeekForSsr,
} from "../../../lib/ssrApi";

export const revalidate = 60; // Оновлення кожну хвилину (ISR)

function safeDecodeSegment(raw: string): string {
  let decoded = raw || "";
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return decoded;
}

export async function generateStaticParams() {
  const { teachers } = await fetchDirectoryForSsr();
  return teachers.map((t) => ({
    slug: toTeacherSlug(t.name),
  }));
}

export async function generateMetadata({
  params,
}: {
  params: { slug: string };
}): Promise<Metadata> {
  const rawSlug = safeDecodeSegment(params.slug || "");
  const { teachers } = await fetchDirectoryForSsr();
  const teacher = findTeacherBySlug(teachers, rawSlug);

  // Як і для груп: відомий довідник без такого викладача означає 404.
  if (!teacher && teachers.length > 0) {
    return { title: "Сторінку не знайдено", robots: { index: false, follow: true } };
  }

  if (!teacher) {
    const fallbackUrl = `${SITE_URL}/teacher/${encodeURIComponent(rawSlug)}`;
    return {
      title: "Розклад викладача — ДФКР",
      description: "Розклад викладачів Дніпровського фахового коледжу радіоелектроніки (ДФКР / КРЕ).",
      alternates: {
        canonical: fallbackUrl,
      },
      openGraph: {
        title: "Розклад викладача — ДФКР",
        description: "Розклад викладачів Дніпровського фахового коледжу радіоелектроніки (ДФКР / КРЕ).",
        url: fallbackUrl,
        type: "website",
        locale: "uk_UA",
        siteName: "Розклад ДФКР",
      },
    };
  }

  const title = `Розклад викладача ${teacher.name} — ДФКР`;
  const description = `Актуальний розклад занять викладача ${teacher.name} у Дніпровському фаховому коледжі радіоелектроніки (ДФКР / КРЕ). Пари на тиждень, чисельник і знаменник, навчальні групи, аудиторії та розклад дзвінків.`;
  const url = `${SITE_URL}/teacher/${toTeacherSlug(teacher.name)}`;

  return {
    title,
    description,
    keywords: [
      `розклад ${teacher.name}`,
      `розклад викладача ${teacher.name}`,
      `${teacher.name} дфкр`,
      "викладачі дфкр",
      "розклад викладачів дфкр",
      "розклад дфкр",
    ],
    alternates: {
      canonical: url,
    },
    openGraph: {
      title,
      description,
      url,
      type: "website",
      locale: "uk_UA",
      siteName: "Розклад ДФКР",
      images: [
        {
          url: "/og-image.png",
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/og-image.png"],
    },
  };
}

export default async function TeacherSchedulePage({
  params,
}: {
  params: { slug: string };
}) {
  const rawSlug = safeDecodeSegment(params.slug || "");
  const { groups, teachers } = await fetchDirectoryForSsr();

  const teacher = findTeacherBySlug(teachers, rawSlug);

  if (!teacher && teachers.length > 0) {
    notFound();
  }

  const ssrNow = new Date();
  const ssrNowIso = ssrNow.toISOString();
  const targetWeekAnchorIso = formatKyivDateIso(getKyivInitialWeekAnchor(ssrNow));
  const teacherId = teacher?.id;
  const scheduleDays = teacherId
    ? await fetchScheduleWeekForSsr({ teacherId, targetDateIso: targetWeekAnchorIso })
    : [];
  const initialWeekStartIso =
    scheduleDays.length > 0 && scheduleDays[0]?.date
      ? getMondayCalendarIso(scheduleDays[0].date)
      : undefined;
  const teacherName = teacher?.name || rawSlug;

  const teacherUrl = `${SITE_URL}/teacher/${toTeacherSlug(teacherName)}`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${teacherUrl}#webpage`,
        url: teacherUrl,
        name: `Розклад викладача ${teacherName} — ДФКР`,
        inLanguage: "uk-UA",
        isPartOf: { "@id": `${SITE_URL}/#website` },
      },
      {
        "@type": "Person",
        name: teacherName,
        jobTitle: "Викладач",
        worksFor: {
          "@type": "EducationalOrganization",
          "@id": "https://kre.dp.ua/#organization",
          name: "Дніпровський фаховий коледж радіоелектроніки",
          sameAs: "https://kre.dp.ua/",
        },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "Головна",
            item: SITE_URL,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: "Викладачі ДФКР",
            item: `${SITE_URL}/teachers`,
          },
          {
            "@type": "ListItem",
            position: 3,
            name: teacherName,
            item: teacherUrl,
          },
        ],
      },
    ],
  };

  return (
    <div className="min-h-dvh bg-transparent text-sys-text-primary">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
      />

      <h1 className="sr-only">
        Розклад викладача {teacherName} — Дніпровський фаховий коледж радіоелектроніки (ДФКР)
      </h1>

      <SchedulePageClient
        initialGroups={groups}
        initialTeachers={teachers}
        initialTeacherId={teacherId}
        initialMode="teacher"
        initialWeek={scheduleDays}
        initialWeekView={
          <PublicWeek
            week={scheduleDays}
            today={formatKyivDateIso(ssrNow)}
            owner={teacherName}
            teacher
          />
        }
        initialWeekStartIso={initialWeekStartIso}
        ssrNowIso={ssrNowIso}
      />
    </div>
  );
}
