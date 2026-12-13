import type { Lesson, LessonMutation, ScheduleResponse, WeekType } from "../api";
import { calendarDateIsoToUtcDate } from "../date";
import { splitRoomTokens } from "../lesson-card/roomResolution";

export function dayFromDate(date: string) {
  const day = calendarDateIsoToUtcDate(date).getUTCDay() || 7;
  return day >= 1 && day <= 5 ? day : 1;
}

export function initialLessonDraft(
  lesson: Lesson | undefined,
  date: string,
  scheduleMode: "student" | "teacher",
  defaultGroupId: number | null,
  defaultTeacherId: number | null,
  initialWeekType: WeekType = "both",
  initialDay?: number,
  initialLessonNumber?: number
): LessonMutation {
  return {
    group_id: lesson?.group_id ?? (scheduleMode === "student" ? (defaultGroupId ?? 0) : 0),
    date,
    day_of_week: date ? dayFromDate(date) : lesson?.day_of_week ?? initialDay ?? 1,
    lesson_number: lesson?.lesson_number ?? initialLessonNumber ?? 1,
    is_replacement: Boolean(date),
    subject_id: lesson?.subject_id,
    teacher_id: lesson ? lesson.teacher_id : (scheduleMode === "teacher" ? defaultTeacherId : null),
    second_teacher_id: lesson?.second_teacher_id ?? null,
    week_type: date ? initialWeekType : lesson?.week_type ?? initialWeekType,
    room: lesson?.room_override ?? "",
  };
}

export function occupiedRooms(
  days: ScheduleResponse[] | null | undefined,
  targetDay: number,
  slot: number,
  weekType: WeekType,
  edited?: Lesson,
  date?: string
) {
  const rooms = new Map<string, string>();
  for (const day of days ?? []) {
    if (date && day.date !== date) continue;
    if ((calendarDateIsoToUtcDate(day.date).getUTCDay() || 7) !== targetDay) continue;
    for (const lesson of day.lessons) {
      if (lesson.is_cancelled || lesson.lesson_number !== slot) continue;
      if (edited && lesson.id === edited.id && lesson.group_id === edited.group_id) continue;
      if (weekType !== "both" && lesson.week_type !== "both" && weekType !== lesson.week_type) continue;
      for (const room of splitRoomTokens(lesson.room_override || lesson.room, true)) {
        rooms.set(room.toLowerCase(), lesson.group_name || lesson.subject_name || "Інше заняття");
      }
    }
  }
  return rooms;
}

export function roomConflict(rooms: Map<string, string>, value: string) {
  const conflicts = splitRoomTokens(value, true)
    .map(room => rooms.get(room.toLowerCase()))
    .filter(Boolean);
  return Array.from(new Set(conflicts)).join(", ");
}
