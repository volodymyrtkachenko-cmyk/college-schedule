"use client";

import { useEffect, useState } from "react";
import { api, type Lesson, type ScheduleResponse } from "../../lib/api";
import { calendarDateIsoToUtcDate, UKR_DAY_MONTH_LONG_FMT } from "../../lib/date";
import { parseLessonMinutes } from "../../lib/schedule/dayHelpers";
import { compareDay, roomAvailability } from "../../lib/schedule/study";
import { formatPlural } from "../../lib/format";
import { getMondayCalendarIso } from "../../lib/calendarDate";
import type { HubContext } from "./StudyHub";

const field = "rounded-xl border border-sys-border min-h-11 px-3 py-2 bg-sys-bg text-base w-full min-w-0";
const label = (iso: string) => UKR_DAY_MONTH_LONG_FMT.format(calendarDateIsoToUtcDate(iso));

function Cell({ lessons }: { lessons: Lesson[] }) {
  return (
    <div className="min-w-0 text-xs sm:text-sm [overflow-wrap:anywhere]">
      {lessons.length ? lessons.map(l => (
        <div key={l.id + "-" + l.group_id} className="py-1">
          <p className="font-semibold">{l.subject_name}</p>
          <p className="text-xs text-sys-text-secondary">{l.group_name} · {l.time}</p>
        </div>
      )) : <span className="text-sys-text-secondary">Вільно</span>}
    </div>
  );
}

export function WeekExplorer({ rooms, day, week, owner, groups, teachers, kind, target, approximate }: HubContext & { rooms: boolean }) {
  const [date, setDate] = useState(day.date);
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState("09:00");
  const [until, setUntil] = useState("10:20");
  const interval = custom ? from + "-" + until : undefined;
  const [number, setNumber] = useState(1);
  const [otherKind, setOtherKind] = useState(kind);
  const [query, setQuery] = useState("");
  const [onlyFree, setOnlyFree] = useState(false);
  const options = (otherKind === "group" ? groups : teachers)
    .filter(item => item.is_active !== false && (kind !== otherKind || item.id !== target));
  const [otherId, setOtherId] = useState(0);
  const other = options.find(o => o.id === otherId);
  const [result, setResult] = useState<{ key: string; data: ScheduleResponse[] }>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const monday = getMondayCalendarIso(date);
  const key = monday + (rooms ? "-rooms" : "-" + otherKind + otherId);
  const selected = week.find(d => d.date === date) ?? day;
  const data = result?.key === key ? result.data : undefined;
  const second = data?.find(d => d.date === date);
  const offline = approximate || !navigator.onLine;

  useEffect(() => {
    if (!rooms && !otherId || offline) return;
    const controller = new AbortController();
    setError("");
    setResult(undefined);
    api.week(!rooms && otherKind === "group" ? otherId : undefined,
      !rooms && otherKind === "teacher" ? otherId : undefined,
      calendarDateIsoToUtcDate(monday), false, controller.signal
    ).then(data => {
      if (!controller.signal.aborted) setResult({ key, data });
    }).catch(() => {
      if (!controller.signal.aborted) setError("Не вдалося завантажити дані за цей тиждень.");
    });
    return () => controller.abort();
  }, [rooms, otherKind, otherId, monday, key, retry, offline]);

  const slots = second ? compareDay(selected, second) : [];
  const available = rooms && data && second ? roomAvailability(data, second, number, interval) : null;
  const free = available?.free.filter(room => room.toLowerCase().includes(query.trim().toLowerCase()));
  const shared = slots.filter(s => !s.left.length && !s.right.length);

  if (offline) return <p>Потрібен актуальний розклад. Підключіться до інтернету й відкрийте цей розділ ще раз.</p>;
  return (
    <div className="space-y-4">
      {!rooms && (
        <div className="space-y-2">
          <p className="text-sm font-semibold">Порівняти {owner} з іншим розкладом</p>
          <div className="grid grid-cols-[auto_1fr] gap-2">
            <select className={field} aria-label="Тип розкладу" value={otherKind}
              onChange={e => { setOtherKind(e.target.value === "group" ? "group" : "teacher"); setOtherId(0); }}>
              <option value="group">Група</option>
              <option value="teacher">Викладач</option>
            </select>
            <select className={field} aria-label="Другий розклад" value={otherId} onChange={e => setOtherId(Number(e.target.value))}>
              <option value={0}>Вибрати…</option>
              {options.map(o => <option value={o.id} key={o.id}>{o.name}</option>)}
            </select>
          </div>
        </div>
      )}
      <div className="grid grid-cols-5 gap-1">
        {week.map((d, i) => (
          <button type="button" key={d.date} aria-pressed={d.date === date} onClick={() => { setDate(d.date); setNumber(1); }}
            className={`rounded-xl py-2 text-sm font-semibold ${d.date === date ? "bg-sys-accentSolid text-sys-onAccent" : "bg-sys-bg"}`}>
            {["Пн", "Вт", "Ср", "Чт", "Пт"][i]} {Number(d.date.slice(-2))}
          </button>
        ))}
      </div>
      {(rooms || other) && (error ?
        <div role="alert">{error} <button className="font-semibold text-sys-accent" onClick={() => setRetry(retry + 1)}>Повторити</button></div>
        : !data ? <p role="status">Завантажуємо розклад…</p>
        : !second ? <p>Дані за {label(date)} відсутні.</p>
        : rooms ? (
          <>
            <label className="flex gap-2 items-center text-sm min-h-11">
              <input type="checkbox" className="size-5" checked={custom} onChange={e => setCustom(e.target.checked)} />
              Задати проміжок часу
            </label>
            <div className="flex gap-2 flex-wrap">
              {custom ? <div className="grid grid-cols-2 gap-2 w-full">
                <label className="text-sm min-w-0">Від<input className={field} type="time" value={from} onChange={e=>setFrom(e.target.value)} /></label>
                <label className="text-sm min-w-0">До<input className={field} type="time" value={until} onChange={e=>setUntil(e.target.value)} /></label>
              </div> : <select className={field + " flex-1"} aria-label="Номер пари" value={number} onChange={e => setNumber(Number(e.target.value))}>
                {slots.map(s => <option value={s.number} key={s.number}>Пара {s.number} · {s.time}</option>)}
              </select>}
              <input className={field + (custom ? "" : " max-w-[36%]")} type="search" aria-label="Номер аудиторії" placeholder="№ ауд." value={query} onChange={e => setQuery(e.target.value)} />
            </div>
            {custom && !parseLessonMinutes(interval) ? <p role="alert">Час завершення має бути пізнішим за початок.</p> : available && free ? (
              <>
                <p className="font-semibold">{label(date)} · {formatPlural(free.length, "аудиторія", "аудиторії", "аудиторій")}</p>
                <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                  {free.map(room => <span key={room} className="py-2 text-center text-sm rounded-lg font-bold bg-sys-accent/10 text-sys-accent">{room}</span>)}
                </div>
                <p className="text-xs leading-relaxed text-sys-text-secondary">Показано номерні аудиторії з розкладу коледжу за цей тиждень, де у вибраний час немає запису. Це не гарантує доступу до приміщення.
                  {available.unknown > 0 && ` Занять без вказаної аудиторії — ${available.unknown}.`}</p>
              </>
            ) : <p>На цю дату немає даних про зайнятість аудиторій.</p>}
          </>
        ) : (
          <>
            <label className="flex gap-2 items-center text-sm">
              <input type="checkbox" checked={onlyFree} onChange={e => setOnlyFree(e.target.checked)} className="size-5" />
              Лише спільні вікна · {shared.length}
            </label>
            <div className="grid grid-cols-[3.2rem_1fr_1fr] gap-2 text-xs text-sys-text-secondary font-bold">
              <span>{date.slice(-2)}.{date.slice(5, 7)}</span><span>{owner}</span><span>{other?.name}</span>
            </div>
            {(onlyFree ? shared : slots).map(s => (
              <div key={s.number} className={`grid grid-cols-[3.2rem_1fr_1fr] gap-2 items-center border-t border-sys-border py-2 ${shared.includes(s) ? "bg-sys-accent/10 rounded-lg" : ""}`}>
                <span className="text-xs font-bold text-center">{s.number}<span className="block text-[11px]">{s.time.split(/[-–—]/)[0]}</span></span>
                <Cell lessons={s.left} /><Cell lessons={s.right} />
              </div>
            ))}
            {onlyFree && shared.length === 0 && <p>Спільних вікон немає</p>}
          </>
        ))}
    </div>
  );
}
