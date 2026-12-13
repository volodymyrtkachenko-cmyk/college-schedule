import type { Lesson, ScheduleResponse } from "../api";
import { formatLessonDetails } from "../format";
import { convertEnToUkLayout, convertUkToEnLayout, looksLikeTypo, parseLessonTeachers } from "../quickJump";
import { inferSubgroup, isChange } from "./dayHelpers";

export interface Audience {
  mode: "teacher" | "student";
  currentTeacherId?: number | null;
  subgroup?: 1 | 2 | null;
  personalTeachers?: string[];
  personalSubgroup?: number | null;
}

export function lessonSummary(lesson: Lesson, audience: Audience) {
  const subgroup = audience.subgroup ?? inferSubgroup(
    parseLessonTeachers(lesson), audience.personalSubgroup, audience.personalTeachers
  );
  const item = formatLessonDetails(lesson, audience.mode, { ...audience, subgroup });
  const online = item.meetings.length > 0 || lesson.is_online || lesson.has_protected_link;
  return {
    title: item.subjectName,
    secondary: item.secondary,
    place: item.roomText || (online ? "Онлайн" : ""),
  };
}

export function weekEntries(week: ScheduleResponse[], audience: Audience) {
  return week.flatMap(day => day.lessons.map(lesson => ({
    date: day.date,
    lesson,
    ...lessonSummary(lesson, audience),
  }))).sort((a, b) => a.date.localeCompare(b.date) || a.lesson.lesson_number - b.lesson.lesson_number);
}

function normalized(value: string) {
  return value.toLowerCase().replace(/['’ʼ`]/g, "").trim();
}

export type WeekFilter = "all" | "changes" | "events";

export function filterWeek(entries: ReturnType<typeof weekEntries>, query: string, filter: WeekFilter) {
  const words = query.trim().split(/\s+/).filter(Boolean).map(word =>
    Array.from(new Set([word, convertEnToUkLayout(word), convertUkToEnLayout(word)].map(normalized))).filter(Boolean)
  );
  const candidates = entries.filter(({ lesson }) => {
    if (filter === "changes" && !isChange(lesson)) return false;
    if (filter === "events" && !lesson.event_type) return false;
    return true;
  });
  if (!words.length) return candidates;
  const matches = (typos: boolean) => candidates.filter(({ lesson, title, secondary, place, date }) => {
    const text = normalized([title, secondary, place, lesson.teacher_name, lesson.group_name, lesson.time, date].join(" "));
    return words.every(variants => variants.some(word => text.includes(word) ||
      (typos && text.split(/[^a-zа-яіїєґ]+/i).some(candidate => looksLikeTypo(word, candidate)))));
  });
  const exact = matches(false);
  return exact.length ? exact : matches(true);
}
