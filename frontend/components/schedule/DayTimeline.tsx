"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ScheduleResponse } from "../../lib/api";
import { formatPlural } from "../../lib/format";
import { getSharedKyivNowSnapshot, subscribeKyivNow, getKyivNow } from "../../lib/lesson-card/kyivClock";
import { dayProgress, getDaySlots, isChange, lessonKey } from "../../lib/schedule/dayHelpers";

function clock(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + " год", minutes % 60 && minutes % 60 + " хв"].filter(Boolean).join(" ");
}

// Scope the lookup to the active day, even when the previous day is animating out.
export function LessonJump({ target, onComplete }: { target: string; onComplete: () => void }) {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const card = marker.current?.parentElement?.querySelector<HTMLElement>(`[data-lesson-key="${target}"]`);
      if (card) {
        card.focus({ preventScroll: true });
        card.scrollIntoView({
          block: "nearest",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        });
      }
      onComplete();
    });
    return () => cancelAnimationFrame(frame);
  }, [target, onComplete]);
  return <span hidden ref={marker} />;
}

export function DayTimeline({ day, onJump }: { day: ScheduleResponse; onJump: (key: string) => void }) {
  const [now, setNow] = useState(getSharedKyivNowSnapshot);
  useEffect(() => {
    setNow(getKyivNow());
    return subscribeKyivNow(setNow);
  }, []);
  const slots = useMemo(() => getDaySlots(day), [day]);
  const minutes = now?.dateIso === day.date ? now.minutes : null;
  const progress = dayProgress(slots, minutes);
  const live = progress?.status === "live";
  const finished = progress?.status === "finished";
  const index = progress?.index ?? 0;
  if (!slots.length) return null;

  let status = "Початок о " + clock(slots[0].start);
  if (progress) {
    const left = duration(progress.remaining);
    if (live) status = "Зараз · ще " + left;
    else if (finished) status = "Заняття завершено";
    else if (progress.status === "break") status = "Перерва · ще " + left;
    else status = "До початку " + left;
  }
  const past = now && now.dateIso > day.date;
  if (past) status = "З " + clock(slots[0].start) + " до " + clock(slots[slots.length - 1].end);
  const end = clock(slots[slots.length - 1].end);

  const next = !past && !finished ? slots[live ? index + 1 : index] : undefined;
  return (
    <div className="mb-2 rounded-xl bg-sys-bg p-3 pb-1">
      <div className="flex flex-wrap justify-between gap-1 text-xs text-sys-text-secondary">
        <span className="font-semibold">{status}</span>
        <span>{formatPlural(slots.length, "пара", "пари", "пар")}{!past && ` · до ${end}`}</span>
      </div>
      {next && <button type="button" className="block w-full text-left py-2 text-sm font-semibold truncate text-sys-text-primary"
        onClick={() => onJump(lessonKey(day.date, next.lessons[0]))}>
        <span className="text-sys-accent">{live ? "Далі · " : ""}{clock(next.start)}</span> · {next.lessons[0].subject_name}
      </button>}
      <div role="group" aria-label="Перейти до пари" className="mt-1 flex flex-wrap gap-x-2">
        {slots.map(({ start, end, lessons }, i) => {
          const lesson = lessons[0];
          const done = past || (minutes !== null && minutes >= end);
          const active = i === index && !past;
          const changed = lessons.some(isChange);
          const label = lessons.map(l => l.subject_name).join(", ");
          return (
            <button key={start} type="button" title={label} onClick={() => onJump(lessonKey(day.date, lesson))}
              aria-label={`Пара ${lesson.lesson_number}, ${clock(start)}, ${label}${changed ? ", зміна" : ""}`}
              aria-current={active && live ? "time" : undefined}
              className={`group min-h-11 min-w-[46px] flex-1 rounded-lg text-xs tabular-nums transition-colors hover:bg-sys-accent/10 ${active ? "font-bold" : "font-medium"}`}>
              <span className={`block h-1.5 rounded-full mb-1.5 group-hover:bg-sys-accent ${active ? "bg-sys-accent" : done ? "bg-sys-text-secondary/60" : "bg-sys-border"}`} />
              <span className="flex items-center justify-center gap-1">
                {clock(start)}
                {changed && <span className="size-1.5 rounded-full bg-sys-warning" />}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
