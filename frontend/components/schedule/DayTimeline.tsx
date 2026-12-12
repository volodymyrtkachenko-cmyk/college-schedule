"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Lesson, ScheduleResponse } from "../../lib/api";
import { formatPlural } from "../../lib/format";
import { getSharedKyivNowSnapshot, subscribeKyivNow, getKyivNow } from "../../lib/lesson-card/kyivClock";
import { dayProgress, getDaySlots, isChange, lessonKey } from "../../lib/schedule/dayHelpers";
import { lessonSummary, type Audience } from "../../lib/schedule/planner";
import { CheckIcon, ChevronRightIcon, CoffeeIcon } from "../ui/Icons";

function clock(minutes: number) {
  return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":");
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return [hours && hours + " год", minutes % 60 && minutes % 60 + " хв"].filter(Boolean).join(" ");
}

interface DayTimelineProps {
  day: ScheduleResponse;
  audience: Audience;
  jumpTarget: string | null;
  onJumpComplete: () => void;
}

export function DayTimeline({ day, audience, jumpTarget, onJumpComplete }: DayTimelineProps) {
  const root = useRef<HTMLDivElement>(null);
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
  const current = slots[index];
  const next = live ? slots[index + 1] : null;
  const summary = current && lessonSummary(current.lessons[0], audience);

  function jump(key: string) {
    const card = root.current?.parentElement?.querySelector<HTMLElement>(`[data-lesson-key="${key}"]`);
    if (!card) return;
    card.focus({ preventScroll: true });
    card.scrollIntoView({
      block: "center",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  useEffect(() => {
    if (!jumpTarget) return;
    const frame = requestAnimationFrame(() => {
      jump(jumpTarget);
      onJumpComplete();
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTarget, onJumpComplete]);

  const jumpTo = (lesson: Lesson) => jump(lessonKey(day.date, lesson));
  if (!slots.length) return <div ref={root} hidden />;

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

  return (
    <div ref={root} className="mb-3 rounded-2xl border border-sys-accent/25 bg-sys-card bg-gradient-to-br from-sys-accent/10 via-transparent to-transparent px-3 pt-3 pb-1.5 shadow-sm sm:px-5 sm:pt-4 sm:pb-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs font-semibold">
        <span className="flex items-center gap-1.5 text-sys-accent">
          {progress?.status === "break" ? <CoffeeIcon /> : finished ? <CheckIcon /> :
            <span aria-hidden className="size-2 rounded-full bg-sys-accent" />}
          {status}
        </span>
        <span className="text-sys-text-secondary">{formatPlural(slots.length, "пара", "пари", "пар")}{!past && ` · до ${end}`}</span>
      </div>
      {current && !past && (
        <button type="button" className="flex w-full min-h-11 items-center justify-between gap-2 text-left py-1.5 hover:text-sys-accent"
          onClick={() => jumpTo(current.lessons[0])}>
          <span className="min-w-0">
            <span className="block truncate text-base sm:text-lg font-bold tracking-tight">
              {summary.title}{current.lessons.length > 1 && ` +${current.lessons.length - 1}`}
              {summary.place && <span className="text-sm font-medium text-sys-text-secondary"> · {summary.place}</span>}
            </span>
            {next && <span className="block truncate text-xs text-sys-text-secondary mt-0.5">
              Далі о {clock(next.start)} · {next.lessons[0].subject_name}{next.lessons.some(isChange) && " · зміна"}
            </span>}
          </span>
          <ChevronRightIcon className="size-5 shrink-0 text-sys-accent" />
        </button>
      )}
      <div role="group" aria-label="Перейти до пари" className="mt-1 flex flex-wrap gap-x-1.5">
        {slots.map(({ start, end, lessons }, i) => {
          const lesson = lessons[0];
          const done = past || (minutes !== null && minutes >= end);
          const active = i === index && !past;
          const changed = lessons.some(isChange);
          const label = lessons.map(l => l.subject_name).join(", ");
          return (
            <button key={start} type="button" title={label} onClick={() => jumpTo(lesson)}
              aria-label={`Пара ${lesson.lesson_number}, ${clock(start)}, ${label}${changed ? ", зміна" : ""}`}
              aria-current={active && live ? "time" : undefined}
              className={`group min-h-11 min-w-[46px] flex-1 rounded-lg text-xs tabular-nums transition-colors hover:bg-sys-accent/10 ${active ? "font-bold text-sys-accent" : "font-medium text-sys-text-secondary"}`}>
              <span className={`block h-1.5 rounded-full mb-1.5 group-hover:bg-sys-accent ${active ? "bg-sys-accent" : done ? "bg-sys-accent/40" : "bg-sys-border"}`} />
              <span className="flex items-center justify-center gap-1">
                {done && <CheckIcon className="hidden sm:block size-3.5" />}
                {clock(start)}
                {changed && <span className="size-1.5 rounded-full bg-amber-600 dark:bg-amber-400" />}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
