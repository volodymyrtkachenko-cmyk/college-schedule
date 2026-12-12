import type { Lesson, ScheduleResponse } from "../api";
import { formatLessonDetails } from "../format";
import { parseLessonTeachers } from "../quickJump";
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
  const words = normalized(query).split(/\s+/);
  return entries.filter(({ lesson, title, secondary, place, date }) => {
    if (filter === "changes" && !isChange(lesson)) return false;
    if (filter === "events" && !lesson.event_type) return false;
    const text = normalized([title, secondary, place, lesson.teacher_name, lesson.group_name, lesson.time, date].join(" "));
    return words.every(word => text.includes(word));
  });
}
