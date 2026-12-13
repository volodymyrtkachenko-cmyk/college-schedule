import type { Lesson, ScheduleResponse } from "../api";
import { addDaysToCalendarIso, parseCalendarDateIso } from "../calendarDate";
import { splitRoomTokens } from "../lesson-card/roomResolution";
import { readStoredItem } from "../browserStorage";

const historyKey = "schedule:reviewed-weeks:v1";
const maxWeeks = 12;

interface Row {
  date: string;
  number: number;
  group: string;
  subject: string;
  teacher: string;
  room: string;
  time: string;
  status: string;
}

export interface ReviewedWeek {
  key: string;
  rows: Row[];
  archive?: { at: number; rows: Row[] }[];
}

export interface WeekChange {
  row: Row;
  kind: "Додано" | "Прибрано" | "Перенесено" | "Змінено" | "Скасовано" | "Відновлено";
  details: string[];
}

function plain(value?: string | null) {
  return (value || "").replace(/(?:https?:\/\/|www\.|(?:meet|classroom)\.google\.com\/|[\w.-]*zoom\.us\/)\S+/gi, "")
    .replace(/\S+@\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 240);
}

function rowFor(date: string, lesson: Lesson): Row {
  const rooms = splitRoomTokens(plain(lesson.room_override || lesson.room), true);
  return {
    date,
    number: lesson.lesson_number,
    group: plain(lesson.group_name) || String(lesson.group_id ?? ""),
    subject: plain(lesson.subject_name || lesson.subject || lesson.event_title),
    teacher: plain(lesson.teacher_name || lesson.teacher),
    room: rooms.join(" / ") || (lesson.is_online || lesson.has_protected_link ? "Онлайн" : ""),
    time: plain(lesson.time).replace(/\s*[-–—]\s*/g, "–"),
    status: lesson.is_cancelled ? "Скасовано" : lesson.is_replacement ? "Заміна" : "За розкладом",
  };
}

export function snapshotForWeek(key: string, monday: string, days: ScheduleResponse[]): ReviewedWeek | null {
  if (!parseCalendarDateIso(monday) || days.length !== 5 || days.some((day, index) =>
    day.estimatedFrom || day.date !== addDaysToCalendarIso(monday, index) || !Array.isArray(day.lessons)
  )) return null;
  const rows = days.flatMap(day => day.lessons
    .filter(lesson => lesson.is_relevant_this_week !== false || lesson.is_cancelled)
    .map(lesson => rowFor(day.date, lesson)));
  return { key, rows };
}

function sameSlot(left: Row, right: Row) {
  return left.date === right.date && left.number === right.number && left.group === right.group;
}

function sameClass(left: Row, right: Row) {
  return left.group === right.group && left.subject === right.subject && left.teacher === right.teacher;
}

export function position(row: Row) {
  return row.date.slice(5).split("-").reverse().join(".") + " · " + row.number + " пара";
}

const fields = [
  ["subject", "Предмет"], ["teacher", "Викладач"], ["room", "Аудиторія"],
  ["time", "Час"], ["status", "Статус"],
] as const;

export function compareWeeks(before: ReviewedWeek, after: ReviewedWeek): WeekChange[] {
  if (before.key !== after.key) return [];
  const old = new Set(before.rows);
  const next = new Set(after.rows);
  const changes: WeekChange[] = [];

  function pair(prev: Row, row: Row) {
    old.delete(prev);
    next.delete(row);
    const moved = !sameSlot(prev, row);
    const details = moved ? [position(prev) + " → " + position(row)] : [];
    for (const [field, label] of fields) {
      if (prev[field] === row[field]) continue;
      details.push(label + " · " + (prev[field] || "—") + " → " + (row[field] || "—"));
    }
    if (!details.length) return;
    const kind = row.status === "Скасовано" ? "Скасовано" : prev.status === "Скасовано" ? "Відновлено" :
      moved ? "Перенесено" : "Змінено";
    changes.push({ row, details, kind });
  }

  // Prefer a matching class over a slot number in a same-day swap.
  for (const row of Array.from(next)) {
    const match = Array.from(old).find(prev => sameSlot(prev, row) && sameClass(prev, row));
    if (match) pair(match, row);
  }
  for (const row of Array.from(next)) {
    const matches = Array.from(old).filter(prev => sameClass(prev, row));
    if (matches.length === 1 && Array.from(next).filter(other => sameClass(other, row)).length === 1) pair(matches[0], row);
  }
  const summary = (row: Row) => [row.time, row.teacher, row.room && "Аудиторія · " + row.room].filter(Boolean);
  for (const row of Array.from(next)) {
    const prev = Array.from(old).find(item => sameSlot(item, row));
    if (prev) pair(prev, row);
    else changes.push({ row, kind: "Додано", details: summary(row) });
  }
  for (const row of Array.from(old)) {
    changes.push({ row, kind: "Прибрано", details: summary(row) });
  }
  return changes.sort((a, b) => a.row.date.localeCompare(b.row.date) || a.row.number - b.row.number);
}

export function changeForLesson(changes: WeekChange[], date: string, lesson: Lesson) {
  if (!changes.length) return;
  const row = rowFor(date, lesson);
  return changes.find(change => change.kind !== "Прибрано" && sameSlot(change.row, row) && sameClass(change.row, row));
}

function validRows(rows: Row[]) {
  return Array.isArray(rows) && rows.every(row => typeof row?.date === "string" && parseCalendarDateIso(row.date) &&
    Number.isInteger(row.number) && typeof row.group === "string" &&
    fields.every(([field]) => typeof row[field] === "string"));
}

export function reviewedWeeks(): ReviewedWeek[] {
  try {
    const data = JSON.parse(readStoredItem(historyKey) || "[]");
    if (!Array.isArray(data)) return [];
    return data.filter(item => typeof item?.key === "string" && validRows(item.rows))
      .slice(0, maxWeeks).map((item: ReviewedWeek) => ({
        ...item,
        archive: Array.isArray(item.archive) ? item.archive.filter(a =>
          Number.isFinite(a?.at) && validRows(a.rows)).slice(0, 5) : [],
      }));
  } catch { return []; }
}

export function reviewLog(owner: string) {
  return reviewedWeeks().filter(w => w.key.startsWith(owner + ":")).flatMap(w =>
    (w.archive ?? []).map(({ at, rows }, i) => ({
      at, changes: compareWeeks({key: w.key, rows}, {key: w.key, rows: w.archive?.[i-1]?.rows ?? w.rows}),
    }))).sort((a,b) => b.at - a.at);
}

export function markReviewed(current: ReviewedWeek) {
  try {
    const weeks = reviewedWeeks();
    const previous = weeks.find(w => w.key === current.key);
    const archive = previous?.archive?.slice() ?? [];
    if (previous && compareWeeks(previous, current).length) archive.unshift({at: Date.now(), rows: previous.rows});
    const updated = { ...current, archive: archive.slice(0, 5) };
    const older = weeks.filter(week => week.key !== current.key);
    window.localStorage.setItem(historyKey, JSON.stringify([updated, ...older].slice(0, maxWeeks)));
    return true;
  } catch { return false; }
}
