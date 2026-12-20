import type { Lesson, ScheduleResponse } from "../api";
import { dayProgress, getDaySlots, lessonKey } from "./dayHelpers";

/**
 * Стан смужки «Зараз / Далі» над парами сьогоднішнього дня.
 * Чиста логіка без React — тестується через node --test.
 */
export type NowNextStatus = "before" | "live" | "break";

export interface NowNextTarget {
  key: string;
  start: number;
  subject: string;
  room: string | null;
  lessonNumber: number;
}

export interface NowNextState {
  status: NowNextStatus;
  /** Хвилин до кінця поточної пари або до початку наступної. */
  remaining: number;
  /** Пара, що триває зараз (лише для status === "live"). */
  current: NowNextTarget | null;
  /** Наступна пара сьогодні, якщо є. */
  next: NowNextTarget | null;
  /** 0..1 — частка поточного проміжку (пари чи перерви), що вже минула. */
  fraction: number;
  /** Скільки пар лишилось після поточної/наступної, включно з наступною. */
  lessonsLeft: number;
}

function toTarget(date: string, slot: { start: number; lessons: Lesson[] }): NowNextTarget {
  const lesson = slot.lessons[0];
  const subjects = Array.from(new Set(slot.lessons.map((l) => l.subject_name).filter(Boolean)));
  return {
    key: lessonKey(date, lesson),
    start: slot.start,
    subject: subjects.join(" / ") || lesson.subject_name,
    room: lesson.room?.trim() || null,
    lessonNumber: lesson.lesson_number,
  };
}

/**
 * Повертає null, коли смужку показувати не треба: інший день, пар немає
 * або всі пари вже завершились.
 */
export function resolveNowNext(
  day: ScheduleResponse | null | undefined,
  now: { dateIso: string; minutes: number } | null,
  /** Не показувати відлік «до початку» глибокої ночі. */
  maxLeadMinutes = 240,
): NowNextState | null {
  if (!day || !now || now.dateIso !== day.date) return null;
  const slots = getDaySlots(day);
  const progress = dayProgress(slots, now.minutes);
  if (!progress || progress.status === "finished") return null;
  if (progress.status === "before" && progress.remaining > maxLeadMinutes) return null;

  const slot = slots[progress.index];
  const isLive = progress.status === "live";
  const nextSlot = isLive ? slots[progress.index + 1] : slot;
  const previousEnd = progress.index > 0 ? slots[progress.index - 1].end : null;

  let fraction = 0;
  if (isLive) {
    fraction = (now.minutes - slot.start) / Math.max(1, slot.end - slot.start);
  } else if (progress.status === "break" && previousEnd !== null) {
    fraction = (now.minutes - previousEnd) / Math.max(1, slot.start - previousEnd);
  }

  return {
    status: progress.status,
    remaining: progress.remaining,
    current: isLive ? toTarget(day.date, slot) : null,
    next: nextSlot ? toTarget(day.date, nextSlot) : null,
    fraction: Math.min(1, Math.max(0, fraction)),
    lessonsLeft: slots.length - progress.index - (isLive ? 1 : 0),
  };
}

export function formatClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** «1 год 5 хв», «40 хв», «2 год». */
export function formatDuration(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h && m) return `${h} год ${m} хв`;
  if (h) return `${h} год`;
  return `${m} хв`;
}

/** Короткий заголовок для смужки та для aria-label. */
export function describeNowNext(state: NowNextState): string {
  const left = formatDuration(state.remaining);
  if (state.status === "live") return `Триває пара · ще ${left}`;
  if (state.status === "break") return `Перерва · ще ${left}`;
  return `До початку пар · ${left}`;
}
