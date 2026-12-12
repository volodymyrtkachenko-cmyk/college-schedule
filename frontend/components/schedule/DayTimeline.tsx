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
    <div ref={root} className="day-overview mb-3 rounded-2xl px-4 pt-4 pb-2 sm:px-6 sm:pt-5 sm:pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
        <span className="inline-flex items-center gap-2">
          {progress?.status === "break" ? <CoffeeIcon /> : finished ? <CheckIcon /> :
            <span aria-hidden className={`size-2 rounded-full ${live ? "bg-[#65f3c4]" : "bg-white/80"}`} />}
          {status}
        </span>
        <span>{formatPlural(slots.length, "пара", "пари", "пар")}{!past && ` · до ${end}`}</span>
      </div>
      {current && !past && (
        <button type="button" className="flex w-full min-h-11 items-center justify-between gap-3 text-left pt-2 pb-1 sm:py-3"
          onClick={() => jumpTo(current.lessons[0])}>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 break-words text-[19px] sm:text-[26px] font-bold tracking-tight leading-tight">
                {summary.title}{current.lessons.length > 1 && ` +${current.lessons.length - 1}`}
              </span>
              {summary.place && <span className="text-xs sm:text-sm rounded-md px-2 py-1 font-semibold bg-white/15">{summary.place}</span>}
            </span>
            {next && <span className="block truncate text-xs sm:text-sm mt-1.5">
              Далі о {clock(next.start)} · {next.lessons[0].subject_name}{next.lessons.some(isChange) && " · зміна"}
            </span>}
          </span>
          <span className="grid place-items-center size-8 shrink-0 rounded-full border border-white/30 bg-white/10">
            <ChevronRightIcon className="size-5" />
          </span>
        </button>
      )}
      <div role="group" aria-label="Перейти до пари" className="mt-1 flex flex-wrap gap-x-2">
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
              className={`group min-h-11 min-w-[46px] flex-1 rounded-lg text-xs tabular-nums transition-colors hover:bg-white/10 ${active ? "font-bold" : "font-medium"}`}>
              <span className={`block h-1.5 rounded-full mb-1.5 group-hover:bg-white ${active ? "bg-white" : done ? "bg-white/55" : "bg-white/25"}`} />
              <span className="flex items-center justify-center gap-1">
                {done && <CheckIcon className="hidden sm:block size-3.5" />}
                {clock(start)}
                {changed && <span className="size-1.5 rounded-full bg-[#ffbe5b]" />}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
