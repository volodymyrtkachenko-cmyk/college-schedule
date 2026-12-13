import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { ScheduleResponse } from "../../lib/api";
import { calendarDateIsoToUtcDate, UKR_DAY_MONTH_LONG_FMT, UKR_WEEKDAY_LONG_FMT } from "../../lib/date";
import { formatLessonCount } from "../../lib/format";
import { filterAndRankEntities } from "../../lib/quickJump";
import { BACKEND_API_URL } from "../../lib/site";
import { completeWeek, publicWeek } from "../../lib/schedule/publicWeek";
import { isChange, lessonKey } from "../../lib/schedule/dayHelpers";
import { filterWeek, weekEntries, type WeekFilter } from "../../lib/schedule/planner";
import { scheduleShareUrl } from "../../lib/schedule/shareLink";
import { ChevronRightIcon, SearchIcon } from "../ui/Icons";
import type { ScheduleToolsProps } from "./ScheduleToolsDialog";

function dayLabel(date: string) {
  const d = calendarDateIsoToUtcDate(date);
  return UKR_WEEKDAY_LONG_FMT.format(d) + ", " + UKR_DAY_MONTH_LONG_FMT.format(d);
}

const filters = [
  ["all", "Усі"],
  ["changes", "Зміни"],
  ["events", "Події"],
] as const;

export function WeekFinder({ context, audience, onSelect, onJump }: ScheduleToolsProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<WeekFilter>("all");
  const [college, setCollege] = useState(false);
  const [scope, setScope] = useState<{start:string; week:ScheduleResponse[]}>();
  const [failed, setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  const [limit,setLimit] = useState(40);
  const start = context.week[0]?.date;
  const ready = scope && scope.start === start;
  useEffect(() => {
    if (!college || ready || !start) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(),15000);
    let active = true;
    setFailed(false);
    fetch(BACKEND_API_URL + "/api/schedule/week?target_date=" + encodeURIComponent(start), {
      credentials:"omit", cache:"no-store", signal:controller.signal
    }).then(async response => {
      if (!response.ok) throw new Error();
      const days = await response.json();
      if (!completeWeek(days, start)) throw new Error();
      if (active) setScope({start,week:publicWeek(days)});
    }).catch(() => { if (active) setFailed(true); }).finally(() => clearTimeout(timer));
    return () => { active=false; clearTimeout(timer); controller.abort(); };
  },[college,ready,start,retry]);
  const entries = useMemo(() => college
    ? ready ? weekEntries(scope.week, {mode:"student"}) : []
    : weekEntries(context.week, audience), [college,ready,scope,context.week,audience]);
  const term = useDeferredValue(query.trim());
  const results = useMemo(() => filterWeek(entries,term,filter),[entries,term,filter]);
  const links = useMemo(() => term && filter === "all" ? (["student","teacher"] as const).flatMap(mode =>
    filterAndRankEntities((mode === "student" ? context.groups : context.teachers).filter(i=>i.is_active!==false),term,mode)
      .slice(0,3).map(r=>({mode,id:r.id,label:r.name}))) : [],[term,filter,context.groups,context.teachers]);

  return (
    <>
      <div className="px-4 sm:px-5 pb-3 border-b border-sys-border">
        <label className="flex h-12 gap-2 items-center border border-sys-border bg-sys-bg focus-within:border-sys-accent rounded-xl px-3">
          <SearchIcon className="size-5 text-sys-text-secondary shrink-0" />
          <input ref={node => {
            // Native showModal() selects the autofocus element after the dialog opens.
            if (node) node.autofocus = matchMedia("(pointer: fine)").matches;
          }} type="search" maxLength={100} aria-label="Пошук занять" placeholder="Предмет, викладач, група, аудиторія"
            value={query} onChange={e => {setLimit(40);setQuery(e.target.value);}}
            className="w-full min-w-0 bg-transparent text-base outline-none placeholder:text-sm placeholder:text-sys-text-muted" />
        </label>
        <div className="grid grid-cols-2 mt-2 rounded-xl bg-sys-bg p-1">
          {[false,true].map(all => <button type="button" key={String(all)} aria-pressed={college===all}
            className="min-h-10 text-sm rounded-lg font-semibold aria-pressed:bg-sys-card aria-pressed:text-sys-accent"
            onClick={()=>{setLimit(40);setCollege(all);}}>{all ? "Весь коледж" : "Цей розклад"}</button>)}
        </div>
        <div className="mt-2 flex gap-1 items-center flex-wrap">
          {filters.map(([value, label]) => (
            <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}
              className={`min-h-9 px-3 rounded-lg text-sm font-semibold ${filter === value ? "bg-sys-accentSolid text-sys-onAccent" : "text-sys-text-secondary hover:bg-sys-bg"}`}>
              {label}
            </button>
          ))}
          <span role="status" className="ml-auto text-xs text-sys-text-secondary">{formatLessonCount(results.length)}</span>
        </div>
      </div>
      <div key={filter + term + college} className="h-[52dvh] max-h-[28rem] min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5 pb-4">
        {!!links.length && <div className="flex gap-2 flex-wrap py-2 border-b border-sys-border">
          {links.map(link=><button type="button" key={link.mode+link.id} onClick={()=>onJump(link)}
            className="min-h-10 rounded-xl bg-sys-bg text-sys-accent px-3 text-sm font-medium text-left">
            {link.mode==="student"?"Група":"Викладач"} · {link.label}
          </button>)}
        </div>}
        {college && !ready && (failed ? <p role="alert" className="py-3 text-sm">Не вдалося отримати розклад коледжу. <button className="min-h-11 font-semibold text-sys-accent" type="button" onClick={()=>setRetry(n=>n+1)}>Повторити</button></p>
          : <p className="py-3" role="status">Отримуємо розклад коледжу…</p>)}
        {(!college || ready) && results.length === 0 && (
          <div className="py-10 text-center">
            <p className="font-semibold">Занять не знайдено</p>
            {(query || filter !== "all") &&
              <button type="button" className="mt-2 p-2 text-sm text-sys-accent" onClick={() => { setQuery(""); setFilter("all"); }}>Скинути фільтри</button>}
          </div>
        )}
        {results.slice(0,limit).map(({ date, lesson, title, secondary, place }, i) => (
          <div key={lessonKey(date, lesson) + "-" + i}>
            {date !== results[i - 1]?.date &&
              <h3 className="pt-4 pb-1 text-xs font-bold text-sys-accent first-letter:uppercase">{dayLabel(date)}</h3>}
            <button type="button" className="flex w-full min-h-16 gap-3 py-3 items-center border-b border-sys-border/60 text-left hover:bg-sys-bg"
              onClick={() => {
                if (!college) { onSelect(date,lesson); return; }
                const url = scheduleShareUrl("student",lesson.group_name,date,false);
                if (url) window.location.assign(new URL(url).pathname + "?date=" + date);
                else if (lesson.group_id) onJump({mode:"student",id:lesson.group_id,label:String(lesson.group_id)});
              }}>
              <span className="shrink-0 text-sm font-bold tabular-nums">{lesson.time.split(/[-–—]/)[0]}</span>
              <span className="flex-1 min-w-0 break-words">
                <span className={`block font-semibold text-sm ${lesson.is_cancelled ? "line-through" : ""}`}>{title}</span>
                <span className="block text-xs mt-1 text-sys-text-secondary">
                  {[college && lesson.group_name, secondary, place].filter(Boolean).join(" · ")}
                </span>
                {isChange(lesson) && <span className="text-xs font-semibold text-sys-status-warnText">
                  {lesson.moved_to_date ? "Перенесено" : lesson.is_cancelled ? "Скасовано" : "Заміна"}
                </span>}
              </span>
              <ChevronRightIcon className="size-4 shrink-0 text-sys-text-muted" />
            </button>
          </div>
        ))}
        {results.length > limit && <button type="button" onClick={()=>setLimit(n=>n+40)}
          className="min-h-12 w-full font-semibold text-sys-accent">Показати ще</button>}
      </div>
    </>
  );
}
