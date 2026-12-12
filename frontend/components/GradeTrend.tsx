"use client";

import { useMemo, useState } from "react";
import type { SubjectSummary } from "../lib/useGradesSummary";
import { gradeTrend } from "../lib/schedule/study";
import { calendarDateIsoToUtcDate, UKR_DAY_MONTH_SHORT_FMT } from "../lib/date";
import { formatPlural } from "../lib/format";

export function GradeTrend({ subjects }: { subjects: SubjectSummary[] }) {
  const [subject, setSubject] = useState("");
  const [week, setWeek] = useState("");
  const points = useMemo(() => gradeTrend(subjects
    .filter(s => !subject || s.subject === subject)
    .flatMap(s => s.grades)), [subject, subjects]);
  if (!subjects.length) return null;
  const active = points.find(p => p.date === week) ?? points[points.length - 1];
  const delta = points.length > 1 ? points[points.length - 1].average - points[points.length - 2].average : null;
  return (
    <section className="bg-sys-card rounded-2xl border border-sys-border p-4">
      <h3 className="font-bold text-sm">Динаміка оцінок</h3>
      <select aria-label="Предмет для аналізу" className="w-full text-sm rounded-lg bg-sys-bg border border-sys-border mt-2 px-2 py-2"
        value={subject} onChange={event => { setSubject(event.target.value); setWeek(""); }}>
        <option value="">Усі предмети</option>
        {subjects.map(s => <option key={s.subject} value={s.subject}>{s.subject}</option>)}
      </select>
      {active ? (
        <>
          <div className="flex items-end gap-1 h-28 mt-3 border-b border-sys-border">
            {points.map(point => (
              <button type="button" key={point.date} aria-pressed={active === point} onClick={() => setWeek(point.date)}
                aria-label={`Тиждень з ${point.date}, середній бал ${point.average.toFixed(2)}`}
                className="flex-1 flex flex-col justify-end h-full gap-1 rounded-t-lg hover:bg-sys-bg">
                <span className="text-[11px] tabular-nums">{point.average.toFixed(1)}</span>
                <span className={`block mx-auto rounded-t-md w-4/5 max-w-9 ${active === point ? "bg-sys-accent" : "bg-sys-accent/35"}`}
                  style={{ height: point.average * 16 + "%" }} />
              </button>
            ))}
          </div>
          <div className="flex gap-1 mt-1 text-center tabular-nums text-[10px] text-sys-text-secondary">
            {points.map(p => <span className="flex-1" key={p.date}>{p.date.slice(-2)}.{p.date.slice(5, 7)}</span>)}
          </div>
          <p aria-live="polite" className="mt-3 text-xs">
            З {UKR_DAY_MONTH_SHORT_FMT.format(calendarDateIsoToUtcDate(active.date))} · {formatPlural(active.count, "оцінка", "оцінки", "оцінок")} · <b>{active.average.toFixed(2)} / 5</b>
          </p>
          {delta !== null && <p className="mt-1 text-xs">Зміна за два останні показані тижні · {delta > 0 ? "+" : ""}{delta.toFixed(2)}</p>}
          <p className="mt-2 text-[11px] text-sys-text-muted">Середнє за тижнями здачі завдань. За відсутності терміну враховано дату публікації.</p>
        </>
      ) : <p className="mt-3 text-sm">Бракує дат для графіка.</p>}
    </section>
  );
}
