"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { api, invalidateGroupStatusCache } from "../lib/api";
import { invalidateScheduleCache } from "../lib/hooks";
import { useToast } from "./ToastProvider";
import {
  syncClassroomQuietly,
  useClassroomSubmissions,
} from "../lib/useClassroomSubmissions";
import { requestClassroomAuth } from "../lib/classroomAuth";

export function ClassroomSyncButton({
  currentGroupId,
  weekStart,
  onSynced,
  compact = false,
  listenGlobalTrigger = true,
}: {
  currentGroupId: number | null;
  weekStart?: string;
  onSynced: (
    detectedGroupId: number,
    tasks?: any[],
    lastSyncedAt?: string | null,
    isSilent?: boolean
  ) => void;
  compact?: boolean;
  listenGlobalTrigger?: boolean;
}) {
  const [syncing, setSyncing] = useState(false);
  const { showToast } = useToast();
  const { linkedEmail, needsRelink } = useClassroomSubmissions();
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;

  const handleSync = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      if (linkedEmail && !needsRelink && currentGroupId) {
        const quietRes = await syncClassroomQuietly(currentGroupId, weekStart);
        if (quietRes.ok) {
          invalidateGroupStatusCache();
          invalidateScheduleCache();
          showToast("Classroom оновлено!", "success");
          return;
        }
        if (!quietRes.needsRelink) {
          // If silent sync failed due to transient error, fall through to interactive auth only if needed
          showToast("Не вдалося оновити Classroom. Спробуйте ще раз.", "error");
          return;
        }
      }

      await requestClassroomAuth({
        groupId: currentGroupId,
        weekStart,
        onSuccess: (res, usedCode) => {
          const switchedGroup =
            currentGroupId !== null && res.group_id && currentGroupId !== res.group_id;
          onSyncedRef.current(
            res.group_id ?? currentGroupId,
            res.personal_tasks ?? res.tasks,
            res.last_synced_at,
            false
          );

          const parts = [`підтягнуто ${res.synced_links ?? 0} онлайн-пар`];
          if (res.synced_tasks > 0) parts.push(`${res.synced_tasks} завдань`);
          if (res.synced_students > 0) parts.push(`${res.synced_students} студентів`);
          const prefix = switchedGroup
            ? `Перемкнуто на вашу групу ${res.group_name}`
            : `Група ${res.group_name}`;
          const autoNote = usedCode ? " (фонове автооновлення активне)" : "";
          showToast(`${prefix}: ${parts.join(", ")}${autoNote}!`, "success");
        },
        onError: (err) => {
          showToast(err.message || "Не вдалося підключитися до Google Classroom", "error");
        },
      });
    } catch {
      // handled in onError
    } finally {
      setSyncing(false);
    }
  }, [syncing, linkedEmail, needsRelink, currentGroupId, weekStart, showToast]);

  useEffect(() => {
    if (!listenGlobalTrigger) return;
    const handleTrigger = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      void handleSync();
    };
    window.addEventListener("trigger-classroom-sync", handleTrigger);
    return () => window.removeEventListener("trigger-classroom-sync", handleTrigger);
  }, [handleSync, listenGlobalTrigger]);

  const isLinked = Boolean(linkedEmail);

  const sizeClass = compact
    ? "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
    : "inline-flex h-8 sm:h-9 items-center gap-1.5 rounded-lg border px-2.5 sm:px-3 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50";

  return (
    <button
      type="button"
      onClick={() => void handleSync()}
      disabled={syncing}
      // Імʼя починається з видимого підпису кнопки (WCAG 2.5.3 «Label in Name»).
      aria-label={
        syncing
          ? undefined
          : isLinked
            ? compact ? "Оновити Classroom (прив'язано)" : "Classroom прив'язано"
            : compact ? "Підключити Google Classroom" : "Прив'язати Classroom"
      }
      title={
        isLinked
          ? `Classroom (прив'язано ${linkedEmail}) — натисніть для синхронізації`
          : "Прив'язати Google Classroom. Сервер лише читає ваші завдання з Classroom і нічого не змінює"
      }
      className={`${sizeClass} ${
        isLinked
          ? "border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/20"
          : "border-sky-500/40 bg-sky-50 dark:bg-sky-500/10 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-500/20"
      }`}
    >
      <svg width={compact ? "13" : "15"} height={compact ? "13" : "15"} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
        <path d="M22 10v6M2 10l10-5 10 5-10 5z" />
        <path d="M6 12v5c3 3 9 3 12 0v-5" />
      </svg>
      <span className={compact ? "" : "hidden sm:inline"}>
        {syncing
          ? "Оновлення..."
          : isLinked
            ? compact
              ? "Оновити"
              : "Classroom"
            : compact
              ? "Підключити"
              : "Прив'язати Classroom"}
      </span>
      {isLinked && !syncing ? (
        <span
          title={`Classroom прив'язано (${linkedEmail})`}
          className="h-2 w-2 rounded-full shrink-0 bg-emerald-400"
        />
      ) : null}
    </button>
  );
}
