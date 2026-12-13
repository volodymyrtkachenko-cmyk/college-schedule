import { isScheduled } from "../../lib/schedule/dayHelpers";
import { visibilityId } from "../../lib/schedule/visibility";
import type { HubContext } from "./StudyHub";

export function LessonVisibility({week, visibility, approximate, owner}: HubContext) {
  return <div className="text-sm space-y-3">
    <p className="font-semibold">{owner}</p>
    <p className="text-sys-text-secondary">Зніміть позначку, щоб приховати конкретну пару на цьому пристрої. Пошук, експорт, сповіщення та статистика враховують повний розклад.</p>
    {visibility.ids.size > 0 && <button type="button" className="min-h-11 font-semibold text-sys-accent"
      onClick={() => visibility.change()}>Показати всі пари цього розкладу за всі тижні</button>}
    {approximate ? <p>Зміна видимості доступна для підтвердженого розкладу.</p> : week.map(d => {
      const lessons = d.lessons.filter(isScheduled);
      if (!lessons.length) return null;
      return <fieldset key={d.date}>
        <legend className="font-semibold text-sys-accent">{d.date.split("-").reverse().join(".")}</legend>
        {lessons.map(l => {
          const id = visibilityId(d.date,l);
          return <label key={id} className="flex gap-3 items-center min-h-12 py-2 border-b border-sys-border">
            <input type="checkbox" className="size-5 shrink-0" checked={!visibility.ids.has(id)}
              onChange={() => visibility.change(id)} />
            <span><span className="block font-medium">{l.subject_name}</span>
              <span className="text-xs text-sys-text-secondary">{l.time} · {l.group_name} · №{l.lesson_number}</span>
            </span>
          </label>;
        })}
      </fieldset>;
    })}
  </div>;
}
