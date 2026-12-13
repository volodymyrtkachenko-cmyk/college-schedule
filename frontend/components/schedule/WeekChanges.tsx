"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ScheduleResponse } from "../../lib/api";
import {
  compareWeeks, reviewLog, markReviewed, position, reviewedWeeks, snapshotForWeek, type WeekChange,
} from "../../lib/schedule/weekChanges";
import { AppDialog } from "../ui/AppDialog";
import { CloseIcon } from "../ui/Icons";
import { useToast } from "../ToastProvider";

const Changes = createContext<{ changes: WeekChange[]; open: () => void }>({ changes: [], open: () => {} });

export function useWeekChanges() {
  return useContext(Changes);
}

interface Props {
  children: ReactNode;
  mode: "student" | "teacher";
  target: number | null;
  start: string;
  days: ScheduleResponse[] | null;
}

export function WeekChanges({ children, mode, target, start, days }: Props) {
  const current = useMemo(() => target && days
    ? snapshotForWeek([mode, target, start].join(":"), start, days)
    : null, [mode, target, start, days]);
  const [pending, setPending] = useState<{ key: string; changes: WeekChange[] } | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    setOpenKey(null);
  }, [current?.key]);

  useEffect(() => {
    if (!current) return;
    function sync() {
      if (!current || document.hidden) return;
      const previous = reviewedWeeks().find(item => item.key === current.key);
      if (!previous) markReviewed(current);
      const changes = previous ? compareWeeks(previous, current) : [];
      setPending(changes.length ? { key: current.key, changes } : null);
    }
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, [current]);

  const key = [mode, target, start].join(":");
  const log = useMemo(() => openKey === key ? reviewLog(mode + ":" + target) : [], [mode, target, key, openKey]);
  const value = useMemo(() => ({
    changes: current && pending && pending.key === key ? pending.changes : [],
    open: () => setOpenKey(key ?? null),
  }), [key, pending, current]);

  const list = (changes: WeekChange[]) => (
            <ol className="divide-y divide-sys-border px-5 text-sm">
              {changes.map(({ row, kind, details }, index) => (
                <li key={index} className="space-y-1 py-3 [overflow-wrap:anywhere]">
                  <div className="text-xs font-semibold text-sys-accent">{position(row)} · {kind}</div>
                  <p className="font-semibold">{row.subject}{mode === "teacher" && row.group && " · " + row.group}</p>
                  {details.map((detail, i) => <p key={i} className="text-sys-text-secondary">{detail}</p>)}
                </li>
              ))}
            </ol>
  );
  const close = () => setOpenKey(null);
  const confirm = () => {
    if (current && !markReviewed(current)) {
      showToast("Не вдалося зберегти позначку на пристрої.", "info");
      return;
    }
    setPending(null);
    close();
  };

  return (
    <Changes.Provider value={value}>
      {children}
      {openKey === key && (
        <AppDialog isOpen onClose={close} labelledBy="week-changes-title" variant="sheet" maxWidth="30rem">
          <div className="flex max-h-[86dvh] flex-col rounded-t-2xl bg-sys-card text-sys-text-primary sm:rounded-2xl pb-safe">
            <div className="flex items-center justify-between gap-2 px-5 py-3">
              <h2 className="font-bold text-lg" id="week-changes-title">{value.changes.length ? "Що змінилося за тиждень" : "Історія змін"}</h2>
              <button type="button" aria-label="Закрити" onClick={close} className="grid size-11 shrink-0 place-items-center rounded-xl hover:bg-sys-bg">
                <CloseIcon className="size-5" />
              </button>
            </div>
            <div className="overflow-y-auto overscroll-contain pb-3">
              {value.changes.length > 0 && <>
                <p className="px-5 text-xs text-sys-text-secondary">Від останнього перегляду на цьому пристрої</p>
                {list(value.changes)}
              </>}
              <p className="px-5 pt-2 text-xs text-sys-text-secondary">Переглянуті зміни цього розкладу в браузері · до 5 записів на тиждень для 12 останніх розкладів.</p>
              {!log.length && <p className="px-5 py-4 text-sm">Переглянутих змін ще немає.</p>}
              {log.map(({at, changes}, i) => <details className="mx-4 mt-2 rounded-xl bg-sys-bg" key={i}>
                <summary className="cursor-pointer p-3 text-sm font-semibold">Переглянуто {new Date(at).toLocaleString("uk-UA", {dateStyle:"short",timeStyle:"short",timeZone:"Europe/Kyiv"})} · {changes.length}</summary>
                {list(changes)}
              </details>)}
            </div>
            {value.changes.length > 0 && <div className="p-4">
              <button type="button" onClick={confirm}
                className="w-full min-h-11 rounded-xl bg-sys-accentSolid font-semibold text-sys-onAccent">
                Позначити як переглянуте
              </button>
            </div>}
          </div>
        </AppDialog>
      )}
    </Changes.Provider>
  );
}
