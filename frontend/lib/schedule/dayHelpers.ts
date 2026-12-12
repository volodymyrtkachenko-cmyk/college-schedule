import type { Lesson, ScheduleResponse } from "../api";

export function parseLessonMinutes(timeStr?: string | null): [number, number] | null {
  if (!timeStr) return null;
  const match = /^(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const [startHour, startMinute, endHour, endMinute] = match.slice(1).map(Number);
  if (startHour > 23 || endHour > 23 || startMinute > 59 || endMinute > 59) return null;
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  return start < end ? [start, end] : null;
}

export function inferSubgroup(
  teachers: { name: string }[],
  personalSubgroup?: number | null,
  personalTeachers: string[] = []
): 1 | 2 | null {
  if (teachers.length !== 2) return null;
  if (personalSubgroup === 1 || personalSubgroup === 2) return personalSubgroup;
  const [first, second] = teachers.map(({ name }) => {
    const surname = name.split(/[\s.]+/)[0].toLowerCase();
    return surname && personalTeachers.some(teacher => {
      const match = teacher.toLowerCase();
      return match && (match.includes(surname) || surname.includes(match));
    });
  });
  if (first && !second) return 1;
  if (second && !first) return 2;
  return null;
}

export function isScheduled(lesson: Lesson) {
  return !lesson.is_cancelled && lesson.is_relevant_this_week !== false;
}

export function isChange(lesson: Lesson) {
  return Boolean(lesson.is_replacement || lesson.is_cancelled || lesson.moved_to_date);
}

export function lessonKey(date: string, lesson: Lesson) {
  return `${date}-${lesson.lesson_number}-${lesson.id}-${lesson.group_id ?? ""}`;
}

export function getDaySlots(day: ScheduleResponse) {
  // A shared class can be returned once per group in the teacher view.
  const slots = new Map<number, { start: number; end: number; lessons: Lesson[] }>();
  for (const lesson of day.lessons) {
    if (!isScheduled(lesson)) continue;
    const range = parseLessonMinutes(lesson.time);
    if (!range) continue;
    const [start, end] = range;
    const slot = slots.get(start);
    if (slot) {
      slot.end = Math.max(slot.end, end);
      slot.lessons.push(lesson);
    } else {
      slots.set(start, { start, end, lessons: [lesson] });
    }
  }
  return Array.from(slots.values()).sort((a, b) => a.start - b.start);
}

export function dayProgress(slots: ReturnType<typeof getDaySlots>, minutes: number | null) {
  if (minutes === null || !slots.length) return null;
  const index = slots.findIndex((slot) => minutes < slot.end);
  if (index < 0) return { status: "finished", index, remaining: 0 } as const;
  const slot = slots[index];
  if (minutes >= slot.start) return { status: "live", index, remaining: slot.end - minutes } as const;
  return { status: index === 0 ? "before" : "break", index, remaining: slot.start - minutes } as const;
}

export function computeLessonBreakState(
  prevLesson: Lesson | null | undefined,
  currentLesson: Lesson,
  isCurrentDayToday: boolean,
  currentMinutes: number
): { isBreakNow: boolean; breakRemainMins: number; breakProgressPct: number } {
  let isBreakNow = false;
  let breakRemainMins = 0;
  let breakProgressPct = 0;
  if (
    prevLesson &&
    isScheduled(prevLesson) && isScheduled(currentLesson) &&
    prevLesson.lesson_number !== currentLesson.lesson_number &&
    isCurrentDayToday &&
    currentMinutes >= 0
  ) {
    const prevRange = parseLessonMinutes(prevLesson.time);
    const currRange = parseLessonMinutes(currentLesson.time);
    if (prevRange && currRange && currentMinutes >= prevRange[1] && currentMinutes < currRange[0]) {
      isBreakNow = true;
      breakRemainMins = currRange[0] - currentMinutes;
      const totalBreak = Math.max(1, currRange[0] - prevRange[1]);
      breakProgressPct = Math.min(
        100,
        Math.max(0, Math.round(((currentMinutes - prevRange[1]) / totalBreak) * 100))
      );
    }
  }
  return { isBreakNow, breakRemainMins, breakProgressPct };
}

export function resolveScheduleOwnerLabel(
  scheduleMode: "student" | "teacher",
  currentGroupName?: string | null,
  currentTeacherName?: string | null,
  lessons?: Lesson[]
): string {
  return scheduleMode === "teacher"
    ? currentTeacherName || lessons?.[0]?.teacher_name || "Розклад викладача"
    : currentGroupName
      ? `Група ${currentGroupName}`
      : lessons?.[0]?.group_name
        ? `Група ${lessons[0].group_name}`
        : "Розклад";
}
