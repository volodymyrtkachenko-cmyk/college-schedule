"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import type { ReferenceRecord, ScheduleResponse } from "../../lib/api";
import type { FullTaskItem } from "../TaskCardItem";
import { formatKyivDateIso } from "../../lib/date";
import { pendingDeadlines, readPlan, type PlanItem } from "../../lib/schedule/study";
import { canNotify, readAlerts, refreshDeadlines } from "../../lib/schedule/deviceAlerts";
import { BellIcon, BuildingIcon, ClipboardListIcon, UsersIcon, ChevronRightIcon } from "../ui/Icons";
import { useToast } from "../ToastProvider";

const StudyDialog = dynamic(() => import("./StudyDialog"), { ssr: false });
const storageKey = "schedule:personal-plan:v1";

function snapshot() {
  try { return localStorage.getItem(storageKey); } catch { return null; }
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(storageKey, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(storageKey, listener);
  };
}

const tools = [
  { id: "plan", text: "Мій план", icon: ClipboardListIcon },
  { id: "rooms", text: "Аудиторії", icon: BuildingIcon },
  { id: "compare", text: "Порівняти", icon: UsersIcon },
  { id: "alerts", text: "Сповіщення", icon: BellIcon },
] as const;

export interface HubContext {
  week: ScheduleResponse[];
  day: ScheduleResponse;
  owner: string;
  kind: "group" | "teacher";
  target: number;
  groups: ReferenceRecord[];
  teachers: ReferenceRecord[];
  tasks: FullTaskItem[];
  ready: boolean;
  approximate: boolean;
}

export function StudyHub(props: HubContext) {
  const [panel, setPanel] = useState<typeof tools[number]["id"] | null>(null);
  const { showToast } = useToast();
  const rawPlan = useSyncExternalStore(subscribe, snapshot, () => null);
  const entries = useMemo(() => readPlan(rawPlan), [rawPlan]);
  const deadlines = useMemo(() => pendingDeadlines(props.tasks), [props.tasks]);
  const { day, target, kind, ready } = props;
  const due = deadlines.filter(d => d.date === day.date);
  const planned = entries.filter(item => !item.done && item.date === day.date);
  const count = planned.length + due.length;
  const first = planned[0]?.text || due[0]?.task.title;
  const days = useMemo(() => {
    const dates = [...entries.filter(t => !t.done), ...deadlines].map(item => item.date);
    const today = formatKyivDateIso();
    return Array.from(new Set(dates.filter(d => d >= today))).sort().slice(0, 60);
  }, [entries, deadlines]);

  useEffect(() => {
    if (!ready || !canNotify() || !readAlerts()?.due) return;
    const sync = () => refreshDeadlines(kind, target, days).catch(() =>
      showToast("Не вдалося оновити нагадування про завдання", "error"));
    const timer = window.setTimeout(sync, 1200);
    window.addEventListener("online", sync);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", sync);
    };
  }, [days, ready, kind, target, showToast]);

  function save(item: PlanItem, remove = false) {
    try {
      const next = readPlan(localStorage.getItem(storageKey)).filter(t => t.id !== item.id);
      if (!remove) next.push(item);
      next.sort((a, b) => Number(a.done) - Number(b.done) || a.date.localeCompare(b.date));
      localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event(storageKey));
      return true;
    } catch {
      return false;
    }
  }

  return (
    <div className="mb-3">
      <div className="grid grid-cols-4 rounded-2xl border border-sys-border bg-sys-card p-1 shadow-xs">
        {tools.map(({ id, text, icon: Icon }) => (
          <button key={id} type="button" onClick={() => setPanel(id)}
            className="flex flex-col sm:flex-row items-center justify-center gap-1.5 min-h-14 sm:min-h-11 text-[11px] max-[359px]:text-[10px] sm:text-[13px] rounded-xl font-semibold text-sys-text-secondary hover:text-sys-accent hover:bg-sys-accent/10 transition-colors">
            <Icon className="size-[18px] text-sys-accent" />
            {text}
          </button>
        ))}
      </div>
      {count > 0 && (
        <button type="button" onClick={() => setPanel("plan")}
          className="mt-2 flex w-full min-h-11 gap-2 items-center text-left rounded-xl bg-sys-accent/10 px-3 py-2 text-sm">
          <span className="shrink-0 text-sys-accent font-bold">На день · {count}</span>
          <span className="truncate">{first}</span>
          <ChevronRightIcon className="ml-auto size-4 shrink-0" />
        </button>
      )}
      {panel && (
        <StudyDialog {...props} panel={panel} entries={entries} save={save}
          deadlines={deadlines} days={days} onClose={() => setPanel(null)} />
      )}
    </div>
  );
}
