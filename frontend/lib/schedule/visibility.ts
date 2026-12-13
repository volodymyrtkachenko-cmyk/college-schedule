import type { Lesson, ScheduleResponse } from "../api";
import { isScheduled } from "./dayHelpers";

// Keep only identifiers. Replacements and rescheduled lessons must remain visible.
export function visibilityId(date: string, lesson: Lesson) {
  return JSON.stringify([date, lesson.lesson_number, lesson.group_id, lesson.id,
    lesson.subject_id ?? lesson.subject_name, lesson.teacher_id, lesson.second_teacher_id,
    lesson.time, !!lesson.is_replacement]);
}

export function hiddenIds(raw: string | null) {
  try {
    const data: unknown = JSON.parse(raw || "[]");
    if (Array.isArray(data)) return new Set(data.filter((v): v is string =>
      typeof v === "string" && v.length <= 800).slice(0, 300));
  } catch { /* Ignore unreadable local preferences. */ }
  return new Set<string>();
}

export function visibleDay(day: ScheduleResponse, hidden: Set<string>) {
  if (!hidden.size || day.estimatedFrom) return day;
  const lessons = day.lessons.filter(l => !isScheduled(l) || !hidden.has(visibilityId(day.date, l)));
  return lessons.length === day.lessons.length ? day : {...day, lessons};
}
