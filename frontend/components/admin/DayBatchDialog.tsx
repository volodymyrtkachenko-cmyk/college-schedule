"use client";

import { useState } from "react";
import type { Lesson, ScheduleResponse } from "../../lib/api";
import { isScheduled } from "../../lib/schedule/dayHelpers";
import { weekConflicts } from "../../lib/schedule/study";
import { AppDialog } from "../ui/AppDialog";
import type { ScheduleBuffer } from "./AdminScheduleEditor";

interface Props {
  buffer: Extract<ScheduleBuffer, { type: "day" }>;
  date: string;
  target?: ScheduleResponse;
  unavailable: boolean;
  onCancel: () => void;
  onApply: (lessons: Lesson[]) => Promise<void>;
}

export function DayBatchDialog({ buffer, date, target, unavailable, onCancel, onApply }: Props) {
  const [busy, setBusy] = useState(false);
  const [excluded, setExcluded] = useState<number[]>([]);
  const action = buffer.mode === "copy" ? "Скопіювати" : "Перенести";
  const lessons = buffer.lessons.filter(isScheduled);
  const rows = lessons.map((lesson, index) => {
    const blocked = !lesson.group_id || !!lesson.event_type || lesson.lesson_number < 1 || lesson.lesson_number > 4 ||
      date === buffer.sourceDate ||
      lessons.some((other, i) => i < index && other.group_id === lesson.group_id && other.lesson_number === lesson.lesson_number) ||
      target?.lessons.some(other => isScheduled(other) && other.group_id === lesson.group_id &&
        other.lesson_number === lesson.lesson_number);
    // The new day's bells can differ. Compare slot numbers until the server applies its times.
    const candidate = { ...lesson, id: Number.MIN_SAFE_INTEGER, time: "" };
    const warnings = target && !blocked ? weekConflicts([{ ...target, lessons: [candidate] }], [target])[0]?.issues : [];
    return { lesson, blocked, warnings, index };
  });
  const selected = rows.filter(row => !row.blocked && !excluded.includes(row.index)).map(row => row.lesson);
  async function apply() {
    if (busy || !target || !selected.length) return;
    setBusy(true);
    try { await onApply(selected); }
    finally { setBusy(false); }
  }
  return (
    <AppDialog isOpen onClose={onCancel} closeDisabled={busy} variant="sheet" labelledBy="batch-heading">
      <div className="max-h-[85dvh] overflow-y-auto rounded-2xl bg-sys-card p-4 text-sm">
        <h2 id="batch-heading" className="text-lg font-bold">{action} вибрані пари</h2>
        <p className="mt-1 text-sys-text-secondary">{buffer.sourceDate} → {date} · Номери пар зберігаються.</p>
        {!target && <p role="status" className="my-3">{unavailable ? "Не вдалося перевірити розклад. Оновіть сторінку." : "Перевіряємо розклад…"}</p>}
        {target && !rows.length && <p role="status" className="my-3">У вибраному дні немає активних пар.</p>}
        {target && rows.map(({ lesson, blocked, warnings, index }) => (
          <label key={index} className="flex min-h-12 items-center gap-3 border-b border-sys-border py-3">
            <input type="checkbox" className="size-5 shrink-0" checked={!blocked && !excluded.includes(index)}
              disabled={busy || blocked} onChange={e => setExcluded(e.target.checked ?
                excluded.filter(i => i !== index) : [...excluded, index])} />
            <span className="min-w-0 break-words">
              {lesson.lesson_number} · {lesson.subject_name} {lesson.group_name}
              {blocked && <span className="block text-xs text-sys-text-secondary">Зайнято або недоступно для цієї дії</span>}
              {!!warnings?.length && <span className="block text-xs text-sys-status-warnText">{warnings.join(" · ")}</span>}
            </span>
          </label>
        ))}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" className="min-h-11 px-3" onClick={onCancel} disabled={busy}>Назад</button>
          <button type="button" className="min-h-11 rounded-xl bg-sys-accentSolid px-4 font-semibold text-sys-onAccent disabled:opacity-50"
            onClick={apply} disabled={busy || !target || !selected.length}>{action} · {selected.length}</button>
        </div>
      </div>
    </AppDialog>
  );
}
