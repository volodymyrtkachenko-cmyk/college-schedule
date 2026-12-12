import type { ScheduleResponse } from "../../lib/api";
import { calendarDateIsoToUtcDate } from "../../lib/calendarDate";
import { UKR_DAY_MONTH_LONG_FMT, UKR_WEEKDAY_LONG_FMT } from "../../lib/date";
import { isScheduled } from "../../lib/schedule/dayHelpers";

// The server ships the actual timetable. Native disclosures also work without JavaScript.
export function PublicWeek({ week, owner, teacher, today }: {
  week: ScheduleResponse[];
  owner: string;
  teacher?: boolean;
  today: string;
}) {
  const active = week.find(day => day.date >= today) ?? week[0];
  return (
    <main id="main-content" className="mx-auto max-w-2xl px-4 py-5 text-sys-text-primary">
      <nav className="flex items-center justify-between gap-3 text-sm font-semibold text-sys-accent">
        <a href={teacher ? "/teachers" : "/groups"}>{teacher ? "Викладачі" : "Усі групи"}</a>
        <a href="/bells">Дзвінки</a>
      </nav>
      <h2 className="my-4 text-xl font-bold">{owner}</h2>
      {!week.length && <p>Розклад на тиждень поки недоступний. Спробуйте оновити сторінку.</p>}
      {week.map(day => {
        const date = calendarDateIsoToUtcDate(day.date);
        const lessons = day.lessons.filter(isScheduled).sort((a, b) => a.lesson_number - b.lesson_number);
        return (
          <details key={day.date} open={day === active} className="mb-2 rounded-xl border border-sys-border bg-sys-card">
            <summary className="cursor-pointer p-3 font-semibold">
              <time dateTime={day.date} className="capitalize">{UKR_WEEKDAY_LONG_FMT.format(date)}</time>
              {", " + UKR_DAY_MONTH_LONG_FMT.format(date)}
            </summary>
            {lessons.length === 0 && (
              <p className="px-3 pb-3 text-sys-text-secondary">{day.period_info?.name || "Пар немає"}</p>
            )}
            {lessons.map((lesson, index) => {
              const person = teacher
                ? lesson.group_name && "Група " + lesson.group_name
                : lesson.teacher_name || lesson.teacher;
              const room = lesson.room_override || lesson.room;
              const info = [person, room && "ауд. " + room, lesson.is_replacement && "Заміна"].filter(Boolean);
              return (
                <div key={index} className="flex gap-3 border-t border-sys-border p-3">
                  <span className="shrink-0 text-sm tabular-nums">{lesson.time}</span>
                  <div className="min-w-0 break-words">
                    <strong>{lesson.event_title || lesson.custom_subject || lesson.subject_name || lesson.subject}</strong>
                    <p className="text-sm text-sys-text-secondary">{info.join(" · ")}</p>
                  </div>
                </div>
              );
            })}
          </details>
        );
      })}
    </main>
  );
}
