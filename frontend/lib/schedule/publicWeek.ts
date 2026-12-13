import type { ScheduleResponse } from "../api";
import { addDaysToCalendarIso } from "../calendarDate";

export function completeWeek(week: ScheduleResponse[], start: string) {
  return Array.isArray(week) && week.length === 5 && week.every((day, index) =>
    day?.date === addDaysToCalendarIso(start, index) && !day.estimatedFrom && Array.isArray(day.lessons) &&
    day.lessons.every(lesson => Number.isInteger(lesson?.lesson_number) && typeof lesson.time === "string" &&
      typeof lesson.subject_name === "string")
  );
}

function clean(value: string | null | undefined) {
  return value?.replace(/(?:https?:\/\/|www\.|(?:meet|classroom)\.google\.com\/|[\w.-]*zoom\.us\/)\S+|\S+@\S+|\[🔒[^\]]*\]/gi, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ").trim() || null;
}

// Allow only display fields, even if the upstream response later gains new private fields.
export function publicWeek(week: ScheduleResponse[]): ScheduleResponse[] {
  return week.map(day => ({
    date: day.date, week_type: day.week_type, learning_mode: day.learning_mode,
    is_shortened_day: day.is_shortened_day, period_info: day.period_info ? {
      id: day.period_info.id, name: clean(day.period_info.name) || "", period_type: day.period_info.period_type,
      start_date: day.period_info.start_date, end_date: day.period_info.end_date,
    } : null,
    lessons: day.lessons.map(l => ({
      id: l.id, group_id: l.group_id, group_name: clean(l.group_name) ?? undefined,
      lesson_number: l.lesson_number, time: l.time, day_of_week: l.day_of_week, week_type: l.week_type,
      subject_id: l.subject_id, subject: clean(l.subject_name) || "", subject_name: clean(l.subject_name) || "",
      teacher_id: l.teacher_id, second_teacher_id: l.second_teacher_id, teacher: clean(l.teacher_name),
      teacher_name: clean(l.teacher_name), room: clean(l.room), room_override: clean(l.room_override),
      teacher_room: clean(l.teacher_room), second_teacher_room: clean(l.second_teacher_room),
      is_relevant_this_week: l.is_relevant_this_week, is_cancelled: l.is_cancelled, is_replacement: l.is_replacement,
      is_online: l.is_online, has_protected_link: l.has_protected_link, moved_to_date: l.moved_to_date,
      moved_to_lesson: l.moved_to_lesson, event_type: l.event_type, event_title: clean(l.event_title), note: null,
    })),
  }));
}
