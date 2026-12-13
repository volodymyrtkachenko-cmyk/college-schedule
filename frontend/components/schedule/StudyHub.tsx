"use client";

import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import type { ReferenceRecord, ScheduleResponse } from "../../lib/api";
import type { FullTaskItem } from "../TaskCardItem";
import { formatKyivDateIso } from "../../lib/date";
import { pendingDeadlines, readPlan, type PlanItem } from "../../lib/schedule/study";
import { canNotify, readAlerts, refreshDeadlines } from "../../lib/schedule/deviceAlerts";
import type { Visibility } from "./useLessonVisibility";
import { SlidersIcon, BarChartIcon, HistoryIcon, BellIcon, BuildingIcon, ClipboardListIcon, UsersIcon, ChevronRightIcon, LightbulbIcon, CloseIcon, ShareUploadIcon } from "../ui/Icons";
import { AppDialog } from "../ui/AppDialog";
import { useLocalAlerts } from "./useLocalAlerts";
import { useWeekChanges } from "./WeekChanges";
import { DayTimeline } from "./DayTimeline";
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
  { id: "notes", text: "Особисті нотатки", icon: ClipboardListIcon },
  { id: "rooms", text: "Аудиторії", icon: BuildingIcon },
  { id: "visibility", text: "Видимість пар", icon: SlidersIcon },
  { id: "load", text: "Навантаження за семестр", icon: BarChartIcon },
  { id: "compare", text: "Порівняти", icon: UsersIcon },
  { id: "alerts", text: "Сповіщення", icon: BellIcon },
] as const;

export interface HubContext {
  visibility: Visibility;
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

interface HubActions {
  verifiedWeek: ScheduleResponse[] | null;
  onGuide: () => void;
  onShare?: () => void;
  onJump?: (key: string) => void;
}

const menuItem = "flex w-full items-center gap-3 px-3 min-h-12 rounded-xl text-sm font-medium hover:bg-sys-bg transition-colors";

export function StudyHub({ verifiedWeek, onGuide, onShare, onJump, ...props }: HubContext & HubActions) {
  const history = useWeekChanges();
  const hiddenCount = props.week.reduce((sum,d,i) =>
    sum + d.lessons.length - (props.visibility.visible[i]?.lessons.length ?? 0), 0);
  const changesDescription = useId();
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<typeof tools[number]["id"] | null>(null);
  const { showToast } = useToast();
  const rawPlan = useSyncExternalStore(subscribe, snapshot, () => null);
  const entries = useMemo(() => readPlan(rawPlan), [rawPlan]);
  const deadlines = useMemo(() => pendingDeadlines(props.tasks), [props.tasks]);
  const { day, target, kind, ready } = props;
  const due = deadlines.filter(d => d.date === day.date);
  const planned = entries.filter(item => !item.done && item.date === day.date);
  const count = planned.length + due.length;
  const days = useMemo(() => {
    const dates = [...entries.filter(t => !t.done), ...deadlines].map(item => item.date);
    const today = formatKyivDateIso();
    return Array.from(new Set(dates.filter(d => d >= today))).sort().slice(0, 60);
  }, [entries, deadlines]);

  useLocalAlerts(kind, target, verifiedWeek, days);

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
    <>
      {hiddenCount > 0 && <button type="button" title="Керувати прихованими парами" aria-label={"Приховано пар за тиждень · " + hiddenCount}
        onClick={()=>setPanel("visibility")} className="min-h-11 px-1 text-xs text-sys-accent font-semibold flex items-center gap-1">
        <SlidersIcon className="size-4" />{hiddenCount}
      </button>}
      <button type="button" aria-label="Дії з розкладом" aria-describedby={history.changes.length ? changesDescription : undefined} aria-haspopup="dialog" title={history.changes.length ? "Є зміни в розкладі" : "Дії з розкладом"}
        onClick={() => setOpen(true)}
        className="relative inline-flex items-center justify-center size-11 rounded-xl text-sys-text-secondary hover:bg-sys-accent/10 hover:text-sys-accent">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
        </svg>
        {history.changes.length > 0 && (
          <span id={changesDescription} className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-sys-accentSolid px-1 text-[10px] font-bold leading-4 text-sys-onAccent">
            <span className="sr-only">Змін у розкладі · </span>{history.changes.length}
          </span>
        )}
        {!history.changes.length && count > 0 && <span aria-hidden className="absolute right-1.5 top-2 size-1.5 rounded-full bg-sys-accent" />}
      </button>
      {open && (
        <AppDialog isOpen onClose={() => setOpen(false)} variant="sheet" labelledBy="actions-title" maxWidth="25rem">
          <div className="bg-sys-card text-sys-text-primary rounded-t-2xl sm:rounded-2xl pb-safe max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="px-3 py-2 flex items-center justify-between">
              <h2 className="pl-2 font-bold text-lg" id="actions-title">Дії з розкладом</h2>
              <button type="button" aria-label="Закрити" className="grid size-11 place-items-center rounded-xl hover:bg-sys-bg" onClick={() => setOpen(false)}>
                <CloseIcon className="size-5" />
              </button>
            </div>
            <div className="px-3 pb-3">
              {history.changes.length > 0 && (
                <button type="button" className={menuItem} onClick={() => { setOpen(false); history.open(); }}>
                  <span className="size-2 rounded-full bg-sys-accent" aria-hidden="true" />
                  Що змінилося · {history.changes.length}
                  <ChevronRightIcon className="ml-auto size-4 text-sys-text-muted" />
                </button>
              )}
              {onJump && <DayTimeline day={day} onJump={key => { setOpen(false); onJump(key); }} />}
              {onShare && (
                <button type="button" className={menuItem} aria-label="Поділитися або додати в календар"
                  onClick={() => { setOpen(false); onShare(); }}>
                  <ShareUploadIcon className="size-[18px] text-sys-accent" />
                  Поділитися або додати в календар
                  <ChevronRightIcon className="ml-auto size-4 text-sys-text-muted" />
                </button>
              )}
              {!history.changes.length && <button type="button" className={menuItem} onClick={() => { setOpen(false); history.open(); }}>
                <HistoryIcon className="size-[18px] text-sys-accent" /> Історія змін
                <ChevronRightIcon className="ml-auto size-4 text-sys-text-muted" />
              </button>}
              {tools.map(({ id, text, icon: Icon }) => (
                <button key={id} type="button" className={menuItem} aria-label={text}
                  onClick={() => { setOpen(false); setPanel(id); }}>
                  <Icon className="size-[18px] text-sys-accent" />
                  {text}
                  <span className="ml-auto text-xs text-sys-text-secondary">{id === "plan" && count > 0 && `На день · ${count}`}</span>
                  <ChevronRightIcon className="size-4 text-sys-text-muted" />
                </button>
              ))}
              <button type="button" className={menuItem + " sm:hidden"} onClick={() => { setOpen(false); onGuide(); }}>
                <LightbulbIcon className="size-[18px] text-sys-accent" />
                Гід та довідник
                <ChevronRightIcon className="ml-auto size-4 text-sys-text-muted" />
              </button>
            </div>
          </div>
        </AppDialog>
      )}
      {panel && (
        <StudyDialog {...props} panel={panel} entries={entries} save={save}
          deadlines={deadlines} days={days} onClose={() => setPanel(null)} />
      )}
    </>
  );
}
