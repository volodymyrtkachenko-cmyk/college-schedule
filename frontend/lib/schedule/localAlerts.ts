import type { ScheduleResponse } from "../api";
import { formatKyivDateIso, getSyncedNow, KYIV_TIME_FMT } from "../date";
import { isScheduled, parseLessonMinutes } from "./dayHelpers";
import type { AlertSettings } from "./deviceAlerts";
import { compareWeeks, position, type ReviewedWeek } from "./weekChanges";
import { lessonSummary } from "./planner";

export function isQuiet(minute: number, interval: AlertSettings["quiet"]) {
  if (!interval) return false;
  const [from, until] = interval;
  return from < until ? minute >= from && minute < until : minute >= from || minute < until;
}

export function localSlots(week: ScheduleResponse[], settings: AlertSettings) {
  const slots: ReviewedWeek = { key: week[0]?.date || "", rows: [] };
  for (const day of week) {
    for (const lesson of day.lessons.filter(isScheduled)) {
      const { title, secondary, place } = lessonSummary(lesson, {
        mode: settings.kind === "group" ? "student" : "teacher",
        subgroup: settings.subgroup, currentTeacherId: settings.target,
      });
      slots.rows.push({
        date: day.date, number: lesson.lesson_number, group: String(lesson.group_id ?? ""),
        subject: title, teacher: secondary, room: place, time: lesson.time, status: "",
      });
    }
  }
  return slots;
}

export function localMessages(
  settings: AlertSettings, week: ScheduleResponse[], deadlines: string[],
  previous: ReviewedWeek | null, sent: Set<string>, now = getSyncedNow()
) {
  const today = formatKyivDateIso(now);
  const [h, m] = KYIV_TIME_FMT.format(now).split(":").map(Number);
  const minute = h * 60 + m;
  const messages: string[] = [];
  if (isQuiet(minute, settings.quiet)) return { slots: previous, messages };
  const slots = localSlots(week, settings);
  if (previous && settings.changes) {
    for (const change of compareWeeks(previous, slots)) {
      messages.push(change.kind === "Перенесено" ? "Перенесено " + change.details[0] :
        position(change.row) + " · " + change.kind.toLowerCase() + " · " + change.row.subject +
        (change.kind === "Змінено" ? " · " + change.details.join(", ") : ""));
    }
  }
  const lessons = week.find(day => day.date === today)?.lessons ?? [];
  for (const lesson of lessons.filter(isScheduled)) {
    const start = parseLessonMinutes(lesson.time)?.[0];
    if (start === undefined || start <= minute || start - minute > settings.minutes) continue;
    const key = today + "/" + start;
    if (sent.has(key)) continue;
    sent.add(key);
    messages.push("Пара №" + lesson.lesson_number + " починається о " + lesson.time.split(/[-–—]/)[0].trim());
  }
  if (settings.due && deadlines.includes(today) && minute >= 540 && minute < 1080 && !sent.has(today)) {
    sent.add(today);
    messages.push("На сьогодні є завдання. Перевірте свій план.");
  }
  return { slots, messages };
}
