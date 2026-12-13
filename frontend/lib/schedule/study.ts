import type { Lesson, ScheduleResponse } from "../api";
import type { GradeItem } from "../useGradesSummary";
import type { FullTaskItem } from "../../components/TaskCardItem";
import { formatKyivDateIso } from "../date";
import { getMondayCalendarIso, parseCalendarDateIso } from "../calendarDate";
import { splitRoomTokens } from "../lesson-card/roomResolution";
import { isScheduled, parseLessonMinutes } from "./dayHelpers";
import { DEFAULT_LESSON_TIMES, SHORTENED_LESSON_TIMES } from "../constants/lessons";

export type PlanItem = {
  id: string;
  date: string;
  text: string;
  note: string;
  done: boolean;
};

export function readPlan(value: string | null): PlanItem[] {
  try {
    const list = JSON.parse(value || "[]");
    return Array.isArray(list) ? list.filter(item =>
      item && typeof item.id === "string" && typeof item.text === "string" &&
      typeof item.note === "string" && typeof item.done === "boolean" &&
      typeof item.date === "string" && parseCalendarDateIso(item.date)
    ) : [];
  } catch {
    return [];
  }
}

export function pendingDeadlines(tasks: FullTaskItem[]) {
  return tasks.flatMap(task => {
    if (["RETURNED", "MANUAL_DONE", "TURNED_IN", "UNKNOWN"].includes(task.state ?? "")) return [];
    const date = task.dueDateIso?.slice(0, 10) || (task.deadline.date && formatKyivDateIso(task.deadline.date));
    return date && parseCalendarDateIso(date) ? [{ date, task }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date));
}

export function roomNames(lesson: Lesson) {
  const raw = lesson.room_override || lesson.room || [lesson.teacher_room, lesson.second_teacher_room].filter(Boolean).join("/");
  return splitRoomTokens(raw, true)
    .map(room => room.replace(/^(?:кабінет|каб\.?|№)\s*/i, "").trim().toUpperCase())
    .filter(room => /^[А-ЯІЇЄA-Z]?-?\d{1,4}(?:[-. ]?[А-ЯІЇЄA-Z0-9])?$/.test(room));
}

function overlaps(lesson: Lesson, number: number, range: [number, number] | null) {
  const other = parseLessonMinutes(lesson.time);
  if (other && range) return other[0] < range[1] && range[0] < other[1];
  return lesson.lesson_number === number;
}

export function compareDay(day: ScheduleResponse, other: ScheduleResponse) {
  const bells = day.is_shortened_day ? SHORTENED_LESSON_TIMES : DEFAULT_LESSON_TIMES;
  const left = day.lessons.filter(isScheduled);
  const right = other.lessons.filter(isScheduled);
  const all = [...left, ...right];
  const numbers = new Set([...Object.keys(bells).map(Number), ...all.map(l => l.lesson_number)]);
  return Array.from(numbers).sort((a, b) => a - b).map(number => {
    const time = all.find(l => l.lesson_number === number && !l.event_type)?.time || bells[number] ||
      all.find(l => l.lesson_number === number)?.time || "";
    const range = parseLessonMinutes(time);
    const matches = (l: Lesson) => overlaps(l, number, range);
    return { number, time, left: left.filter(matches), right: right.filter(matches) };
  });
}

export function roomAvailability(week: ScheduleResponse[], day: ScheduleResponse, number: number, interval?: string) {
  const active = day.lessons.filter(isScheduled);
  if (!active.length) return null;
  const slot = compareDay(day, day).find(s => s.number === number);
  if (!slot) return null;
  const rooms = new Set(week.flatMap(d => d.lessons.filter(isScheduled).flatMap(roomNames)));
  const range = parseLessonMinutes(interval);
  if (interval !== undefined && !range) return null;
  const busy = range ? active.filter(l => {
    const span = parseLessonMinutes(l.time);
    return !span || (span[0] < range[1] && span[1] > range[0]);
  }) : slot.left;
  const occupied = new Set(busy.flatMap(roomNames));
  return {
    free: Array.from(rooms).filter(room => !occupied.has(room)).sort((a, b) => a.localeCompare(b, "uk", { numeric: true })),
    unknown: busy.filter(l => !roomNames(l).length && !l.is_online && !l.has_protected_link).length,
    time: interval ?? slot.time,
  };
}

export function weekConflicts(selected: ScheduleResponse[], college: ScheduleResponse[]) {
  return selected.flatMap(day => {
    const others = college.find(d => d.date === day.date)?.lessons.filter(isScheduled) ?? [];
    return day.lessons.filter(isScheduled).flatMap(lesson => {
      const rooms = roomNames(lesson);
      const teachers = [lesson.teacher_id, lesson.second_teacher_id].filter(Boolean);
      const range = parseLessonMinutes(lesson.time);
      const issues = new Set<string>();
      for (const other of others) {
        if (lesson.id === other.id && lesson.group_id === other.group_id) continue;
        if (lesson.stream_id && lesson.stream_id === other.stream_id) continue;
        if (!overlaps(other, lesson.lesson_number, range)) continue;
        const group = other.group_name || "інша група";
        if (lesson.group_id && lesson.group_id === other.group_id) issues.add("Дві пари в групи " + group);
        if (teachers.some(id => id === other.teacher_id || id === other.second_teacher_id)) {
          issues.add("Викладач має пару в групі " + group);
        }
        for (const room of roomNames(other)) {
          if (rooms.includes(room)) issues.add("Ауд. " + room + " також у групи " + group);
        }
      }
      return issues.size ? [{ lesson, date: day.date, issues: Array.from(issues) }] : [];
    });
  });
}

export function gradeTrend(grades: GradeItem[]) {
  const weeks = new Map<string, number[]>();
  for (const grade of grades) {
    const date = (grade.date || grade.publishedAt)?.slice(0, 10);
    if (!date || !parseCalendarDateIso(date)) continue;
    const monday = getMondayCalendarIso(date);
    const points = weeks.get(monday) ?? [];
    points.push(grade.grade5);
    weeks.set(monday, points);
  }
  return Array.from(weeks).sort(([a], [b]) => a.localeCompare(b)).slice(-8).map(([date, points]) => ({
    date, count: points.length, average: points.reduce((sum, value) => sum + value, 0) / points.length,
  }));
}
