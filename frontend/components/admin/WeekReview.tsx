"use client";

import { useRef, useState, useEffect } from "react";
import { api, type Lesson, type ScheduleResponse } from "../../lib/api";
import { calendarDateIsoToUtcDate, UKR_DAY_MONTH_SHORT_FMT } from "../../lib/date";
import { publicWeek } from "../../lib/schedule/publicWeek";
import { weekEntries } from "../../lib/schedule/planner";
import { AppDialog } from "../ui/AppDialog";
import { weekConflicts } from "../../lib/schedule/study";
import { isChange, isScheduled, lessonKey } from "../../lib/schedule/dayHelpers";
import { CheckCircleIcon, AlertTriangleIcon } from "../ui/Icons";

interface Props {
  week: ScheduleResponse[];
  student: boolean;
  edit: (lesson: Lesson, date: string) => void;
}

export function WeekReview({ week, edit, student }: Props) {
  const [preview, setPreview] = useState(false);
  const [subgroup, setSubgroup] = useState<1 | 2 | null>(null);
  const [report, setReport] = useState<ReturnType<typeof weekConflicts> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [changes, setChanges] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    setReport(null);
    setBusy(false);
    setError(false);
    return () => controller.current?.abort();
  }, [week]);
  const rows = week.flatMap(day => day.lessons.map(lesson => ({ date: day.date, lesson })));
  const changed = rows.filter(r => isChange(r.lesson));
  const estimated = week.some(day => day.estimatedFrom);

  async function check() {
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError(false);
    setReport(null);
    try {
      const college = await api.week(undefined, undefined, calendarDateIsoToUtcDate(week[0].date), false, request.signal);
      if (!college.length || !navigator.onLine || week.some(day => !college.some(d => d.date === day.date))) {
        throw new Error("Incomplete week");
      }
      if (!request.signal.aborted) setReport(weekConflicts(week, college));
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="mb-4 rounded-2xl bg-sys-card border border-sys-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-bold">Перевірка тижня</h3>
          <p className="text-xs text-sys-text-secondary mt-1">Занять · {rows.filter(r => isScheduled(r.lesson)).length} &nbsp; Скасовано · {rows.filter(r => r.lesson.is_cancelled).length}</p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          {student && <button type="button" disabled={estimated} onClick={() => setPreview(true)}
            className="rounded-xl bg-sys-bg px-3 py-2.5 text-sm font-semibold">Очима студента</button>}
          <button type="button" aria-expanded={changes} onClick={() => setChanges(!changes)}
            className="rounded-xl bg-sys-bg px-3 py-2.5 text-sm font-semibold">Зміни · {changed.length}</button>
          <button type="button" disabled={busy || estimated} onClick={check}
            className="rounded-xl bg-sys-accentSolid px-3 py-2.5 text-sys-onAccent text-sm font-semibold disabled:opacity-50">
            {busy ? "Перевіряємо…" : "Знайти накладки"}
          </button>
        </div>
      </div>
      {student && preview && (
        <AppDialog isOpen onClose={() => setPreview(false)} variant="sheet" labelledBy="preview-heading">
          <div className="max-h-[85dvh] overflow-auto rounded-2xl bg-sys-card p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-bold text-lg" id="preview-heading">Очима студента</h2>
              <button type="button" className="min-h-11 px-2 text-sys-accent" onClick={() => setPreview(false)}>Закрити</button>
            </div>
            <label className="mt-2 flex items-center justify-between gap-2">Підгрупа
              <select value={subgroup ?? 0} className="form-control px-3 py-2" onChange={e =>
                setSubgroup(e.target.value === "1" ? 1 : e.target.value === "2" ? 2 : null)}>
                <option value={0}>Обидві</option><option value={1}>Перша</option><option value={2}>Друга</option>
              </select>
            </label>
            {publicWeek(week).map(day => {
              const lessons = weekEntries([day], { mode: "student", subgroup }).filter(entry => isScheduled(entry.lesson));
              return <section key={day.date} className="mt-4">
                <h3 className="font-semibold text-sys-accent">{UKR_DAY_MONTH_SHORT_FMT.format(calendarDateIsoToUtcDate(day.date))}</h3>
                {!lessons.length && <p className="py-2 text-sys-text-secondary">Занять немає</p>}
                {lessons.map(({ lesson, title, secondary, place }) => (
                  <div key={lessonKey(day.date, lesson)} className="flex gap-3 py-2 border-b border-sys-border">
                    <span className="shrink-0 tabular-nums">{lesson.time}</span>
                    <div className="min-w-0 break-words"><strong>{title}</strong>
                      <p className="text-xs text-sys-text-secondary">{[secondary, place, lesson.is_replacement && "Заміна"].filter(Boolean).join(" · ")}</p>
                    </div>
                  </div>
                ))}
              </section>;
            })}
          </div>
        </AppDialog>
      )}
      {(error || estimated) && <p role="alert" className="mt-3 text-sm">Для перевірки потрібен актуальний розклад коледжу.</p>}
      {report && <p role="status" className="mt-3 flex gap-2 items-center text-sm font-semibold">
        {report.length ? <AlertTriangleIcon /> : <CheckCircleIcon />}
        {report.length ? "Можливі накладки · " + report.length : "Накладок за групами, викладачами й номерними аудиторіями не виявлено"}
      </p>}
      {changes && !changed.length && <p className="mt-3 text-sm">На цей тиждень змін немає.</p>}
      {(report ?? []).map(({ date, lesson, issues }) => (
        <button type="button" key={lessonKey(date, lesson)} onClick={() => edit(lesson, date)}
          className="w-full mt-2 p-3 rounded-xl text-left bg-sys-bg text-sm hover:text-sys-accent">
          <strong>{UKR_DAY_MONTH_SHORT_FMT.format(calendarDateIsoToUtcDate(date))} · Пара {lesson.lesson_number} · {lesson.subject_name}</strong>
          <span className="block text-xs mt-1">{issues.join(" · ")} · Відкрити</span>
        </button>
      ))}
      {changes && changed.map(({ date, lesson }) => (
        <p key={lessonKey(date, lesson)} className="mt-2 border-t border-sys-border pt-2 text-sm">
          {UKR_DAY_MONTH_SHORT_FMT.format(calendarDateIsoToUtcDate(date))} · {lesson.lesson_number} · {lesson.subject_name} · {lesson.is_cancelled ? "Скасовано" : lesson.moved_to_date ? "Перенесено" : "Заміна"}
        </p>
      ))}
    </section>
  );
}
