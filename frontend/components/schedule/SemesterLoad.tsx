import { useEffect, useState } from "react";
import { api, type StatisticsResponse } from "../../lib/api";
import { loadSummary } from "../../lib/schedule/loadSummary";
import type { HubContext } from "./StudyHub";

const stamp = (date: string) => date.slice(5).split("-").reverse().join(".");

export function SemesterLoad({kind, target, owner}: HubContext) {
  const [data, setData] = useState<StatisticsResponse>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [weekly,setWeekly] = useState(true);
  useEffect(() => {
    let active = true;
    setError(false);
    api.statistics(kind === "group" ? {groupId: target} : {teacherId: target})
      .then(value => { if (active) setData(value); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [kind,target,attempt]);
  if (error) return <p role="alert">Не вдалося отримати дані. <button type="button" className="min-h-11 text-sys-accent" onClick={()=>setAttempt(a=>a+1)}>Повторити</button></p>;
  if (!data) return <p role="status">Підраховуємо години…</p>;
  if (!data.semester_start || !data.through_date || data.through_date < data.semester_start || !data.total_hours)
    return <p>За цей семестр ще немає даних про заняття.</p>;
  const {weeks, weekdays, days} = loadSummary(data.daily_hours ?? {}, data.semester_start, data.through_date);
  const series = weekly ? weeks.map(x => ({label: stamp(x.date), value:x.hours}))
    : weekdays.map((value,i)=>({label:["Пн","Вт","Ср","Чт","Пт"][i],value}));
  const peak = Math.max(1,...series.map(x=>x.value));
  const subjects = [...(data.subjects ?? data.entries)].sort((a,b)=>b.completed_hours-a.completed_hours);
  return <div className="space-y-4 text-sm">
    <p className="font-semibold">{owner} · {stamp(data.semester_start)} – {stamp(data.through_date)}</p>
    <div className="flex gap-2 flex-wrap">
      {[[data.total_hours,"акад. годин"], [data.total_hours/2,"пар"], [days || "—","навчальних днів"]].map(([count,label]) =>
        <div key={label} className="flex-1 bg-sys-bg rounded-xl p-3">
          <strong className="block text-xl tabular-nums">{count}</strong><span className="text-xs text-sys-text-secondary">{label}</span>
        </div>)}
    </div>
    <p className="text-xs text-sys-text-secondary">За офіційним розкладом до вказаної дати включно. Скасування виключено. Відвідування не враховується.</p>
    {!!days && <>
      <div className="flex gap-2">
        {[true,false].map(w=><button type="button" key={String(w)} aria-pressed={weekly===w}
          className="flex-1 rounded-xl min-h-11 font-semibold aria-pressed:bg-sys-accentSolid aria-pressed:text-sys-onAccent"
          onClick={()=>setWeekly(w)}>{w?"За тижнями":"За днями тижня"}</button>)}
      </div>
      {weekly && <p className="text-xs text-sys-text-secondary">Дати позначають початок тижня.</p>}
      <ul className="space-y-2">
        {series.map(({label,value})=><li className="flex items-center gap-3 tabular-nums" key={label}>
          <span className="w-12">{label}</span><span className="flex-1 h-2 rounded-full bg-sys-bg">
            <span className="block h-full rounded-full bg-sys-accentSolid" style={{width:value/peak*100+"%"}} /></span>
          <span className="w-14 text-right">{value} год</span>
        </li>)}
      </ul>
    </>}
    <h3 className="font-semibold">Предмети · годин за розкладом / план</h3>
    <ul>{subjects.map(item=><li key={item.id} className="flex justify-between gap-3 py-2 border-t border-sys-border">
      <span>{item.name}</span><strong className="shrink-0">{item.completed_hours} / {item.planned_hours || "—"}</strong>
    </li>)}</ul>
  </div>;
}
