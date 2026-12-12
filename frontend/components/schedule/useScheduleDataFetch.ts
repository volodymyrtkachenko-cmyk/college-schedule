"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScheduleResponse, api, invalidateGroupStatusCache } from "../../lib/api";
import { requestClassroomAuth } from "../../lib/classroomAuth";
import { invalidateScheduleCache, pruneGroupAuxiliaryCaches } from "../../lib/hooks";
import { KYIV_DATE_FMT, KYIV_TIME_FMT, formatKyivDateIso, getKyivInitialWeekAnchor } from "../../lib/date";
import {
  aggregateClassroomTasks,
  countOverdueClassroomTasks,
  mergeTasksLists,
} from "../../lib/schedule";
import {
  consumePendingClassroomReturn,
  getClassroomSilentAuth,
  setClassroomNeedsRelink,
  syncClassroomQuietly,
  syncPersonalSubmissions,
  useClassroomSubmissions,
} from "../../lib/useClassroomSubmissions";
import { formatTaskWord, DEFAULT_TASK_FILTERS, useTaskGroups } from "../../lib/useTaskGroups";
import { useUserSettings } from "../../lib/useUserSettings";
import type { FullTaskItem } from "../TaskCardItem";
import type { ReturnTarget } from "./useScheduleSelection";

const tasksMemoryCache = new Map<number, { tasks: any[]; lastSyncedAt: string | null }>();
const EMPTY_TASKS: FullTaskItem[] = [];

interface UseScheduleDataFetchParams {
  groupId: number | null;
  setGroupId: (id: number) => void;
  mode: "student" | "teacher";
  week: ScheduleResponse[];
  weekAnchorDate: Date;
  currentWeekNumber: number | null;
  returnTarget: ReturnTarget | null;
  setToast: (msg: string, type?: "success" | "error" | "info") => void;
  setOverdueCount: (count: number) => void;
  onOpenTeacherPinModal: (groupName: string | null) => void;
  enableSidebarTaskGroups?: boolean;
}

export function useScheduleDataFetch({
  groupId,
  setGroupId,
  mode,
  week,
  weekAnchorDate,
  currentWeekNumber,
  returnTarget,
  setToast,
  setOverdueCount,
  onOpenTeacherPinModal,
  enableSidebarTaskGroups = true,
}: UseScheduleDataFetchParams) {
  const [classroomTasks, setClassroomTasks] = useState<any[]>([]);
  const [classroomLastSyncedAt, setClassroomLastSyncedAt] = useState<string | null>(null);
  const classroomLastSyncedAtRef = useRef<string | null>(null);
  classroomLastSyncedAtRef.current = classroomLastSyncedAt;
  const { isLinked, isLinkedToGroup, submissions, personalTeachers, personalSubgroup } = useClassroomSubmissions();
  const { settings } = useUserSettings();
  const hasGroupTaskAccess = mode !== "student" || isLinkedToGroup(groupId);

  const readCachedGroupTasks = useCallback((gid: number | null): any[] => {
    if (typeof window === "undefined" || !gid) return [];
    try {
      const linkedGid = Number(localStorage.getItem("schedule:classroom_linked_group_id")) || null;
      if (linkedGid === gid) {
        const personalRaw = localStorage.getItem("schedule:classroom_tasks");
        const personalList = personalRaw ? JSON.parse(personalRaw) : null;
        if (Array.isArray(personalList) && personalList.length > 0) {
          return personalList;
        }
      }
      const groupRaw = localStorage.getItem(`schedule:classroom_group_tasks:${gid}`);
      const groupList = groupRaw ? JSON.parse(groupRaw) : [];
      return Array.isArray(groupList) ? groupList : [];
    } catch {
      return [];
    }
  }, []);

  const accessGenerationRef = useRef(0);

  useEffect(() => {
    const clearCaches = () => {
      accessGenerationRef.current += 1;
      tasksMemoryCache.clear();
      setClassroomTasks([]);
      setClassroomLastSyncedAt(null);
    };
    window.addEventListener("classroom-access-changed", clearCaches);
    return () => {
      window.removeEventListener("classroom-access-changed", clearCaches);
    };
  }, []);

  useEffect(() => {
    if (!groupId) {
      setClassroomTasks([]);
      setClassroomLastSyncedAt(null);
      return;
    }
    const mem = tasksMemoryCache.get(groupId);
    if (mem) {
      setClassroomTasks(mem.tasks);
      setClassroomLastSyncedAt(mem.lastSyncedAt ?? null);
      return;
    }
    const cached = readCachedGroupTasks(groupId);
    if (cached.length > 0) {
      tasksMemoryCache.set(groupId, { tasks: cached, lastSyncedAt: null });
      setClassroomTasks(cached);
      setClassroomLastSyncedAt(null);
    } else {
      setClassroomTasks([]);
      setClassroomLastSyncedAt(null);
    }
  }, [groupId, readCachedGroupTasks]);

  const returnSyncPendingToastRef = useRef(false);

  useEffect(() => {
    const handlePersonalTasksSynced = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail || !Array.isArray(detail.tasks)) return;
      const targetGid = detail.groupId ? Number(detail.groupId) : groupId;
      if (detail.groupId && groupId && Number(detail.groupId) !== Number(groupId)) return;
      const effectiveSyncAt = detail.lastSyncedAt ?? classroomLastSyncedAtRef.current;
      if (detail.lastSyncedAt) {
        setClassroomLastSyncedAt(detail.lastSyncedAt);
      }
      setClassroomTasks((prev) => {
        const next = detail.replace ? detail.tasks : mergeTasksLists(prev, detail.tasks);
        if (targetGid) {
          tasksMemoryCache.set(targetGid, { tasks: next, lastSyncedAt: effectiveSyncAt });
        }
        return next;
      });
      if (returnSyncPendingToastRef.current) {
        returnSyncPendingToastRef.current = false;
        const newlyCompleted = Number(detail.newlyCompletedCount || 0);
        if (newlyCompleted > 0) {
          setToast(
            `Classroom оновлено: ${newlyCompleted} ${formatTaskWord(newlyCompleted)} позначено зданим`,
            "success"
          );
        }
      }
    };
    window.addEventListener("classroom-tasks-synced", handlePersonalTasksSynced);
    return () => window.removeEventListener("classroom-tasks-synced", handlePersonalTasksSynced);
  }, [groupId, setToast]);

  const syncInFlightRef = useRef(false);
  const weekStartStr = useMemo(() => formatKyivDateIso(weekAnchorDate), [weekAnchorDate]);

  useEffect(() => {
    const handleGlobalTrigger = (e: Event) => {
      if (e.defaultPrevented || syncInFlightRef.current) return;
      e.preventDefault();
      syncInFlightRef.current = true;
      void requestClassroomAuth({
        groupId,
        weekStart: weekStartStr,
        onSuccess: (res, usedCode) => {
          const gid = res.group_id ?? groupId;
          if (!returnTarget && gid && gid !== groupId) {
            setGroupId(gid);
          }
          const incomingPersonal = Array.isArray(res?.personal_tasks)
            ? res.personal_tasks
            : Array.isArray(res?.tasks)
              ? res.tasks
              : null;
          if (incomingPersonal && gid) {
            tasksMemoryCache.set(gid, {
              tasks: incomingPersonal,
              lastSyncedAt: res.last_synced_at ?? null,
            });
            setClassroomTasks(incomingPersonal);
          }
          const parts = [`підтягнуто ${res.synced_links ?? 0} онлайн-пар`];
          if (res.synced_tasks > 0) parts.push(`${res.synced_tasks} завдань`);
          if (res.synced_students > 0) parts.push(`${res.synced_students} студентів`);
          const prefix =
            groupId !== null && res.group_id && groupId !== res.group_id
              ? `Перемкнуто на вашу групу ${res.group_name}`
              : `Група ${res.group_name}`;
          const autoNote = usedCode ? " (фонове автооновлення активне)" : "";
          setToast(`${prefix}: ${parts.join(", ")}${autoNote}!`, "success");
        },
        onError: (err) => {
          setToast(err.message || "Не вдалося підключитися до Google Classroom", "error");
        },
      })
        .catch(() => {})
        .finally(() => {
          syncInFlightRef.current = false;
        });
    };
    window.addEventListener("trigger-classroom-sync", handleGlobalTrigger);
    return () => window.removeEventListener("trigger-classroom-sync", handleGlobalTrigger);
  }, [groupId, weekStartStr, returnTarget, setGroupId, setToast]);

  useEffect(() => {
    const handlePrompt = (e?: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (detail?.isTeacherView) {
        onOpenTeacherPinModal(detail?.groupName || null);
        return;
      }
      setToast("Для перегляду онлайн-пари прив'яжіть Google Classroom цієї групи", "info");
      window.dispatchEvent(new CustomEvent("trigger-classroom-sync"));
    };
    window.addEventListener("prompt-classroom-link", handlePrompt);
    return () => window.removeEventListener("prompt-classroom-link", handlePrompt);
  }, [setToast, onOpenTeacherPinModal]);

  const formattedSyncTime = useMemo(() => {
    if (!classroomLastSyncedAt) return null;
    try {
      const d = new Date(classroomLastSyncedAt);
      if (isNaN(d.getTime())) return null;
      return KYIV_TIME_FMT.format(d);
    } catch {
      return null;
    }
  }, [classroomLastSyncedAt]);

  const currentGroupIdRef = useRef<number | null>(groupId);
  currentGroupIdRef.current = groupId;
  const lastKnownSyncAtRef = useRef<Map<number, string>>(new Map());
  const [initialClassroomReady, setInitialClassroomReady] = useState(false);

  const checkAndRefreshScheduleIfUpdated = useCallback((gid: number, incomingSyncAt?: string | null) => {
    if (!incomingSyncAt || typeof window === "undefined") return;
    let prevKnown = lastKnownSyncAtRef.current.get(gid) ?? null;
    if (!prevKnown) {
      try {
        prevKnown = localStorage.getItem(`schedule:last_synced_at:${gid}`);
      } catch {}
    }
    lastKnownSyncAtRef.current.set(gid, incomingSyncAt);
    try {
      localStorage.setItem(`schedule:last_synced_at:${gid}`, incomingSyncAt);
    } catch {}
    if (prevKnown && prevKnown !== incomingSyncAt) {
      invalidateScheduleCache();
    }
  }, []);

  const pollTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const clearPollTimers = useCallback(() => {
    for (const t of pollTimersRef.current) clearTimeout(t);
    pollTimersRef.current = [];
  }, []);

  const fetchClassroomTasks = useCallback(
    async (gid: number, options?: { forceLivePersonal?: boolean }) => {
      const reqGen = accessGenerationRef.current;
      let groupFallbackTasks: any[] = [];
      let linkedAfterStatus = isLinkedToGroup(gid);

      const statusPromise = api.classroom.groupStatus(gid).catch(() => null);

      let personalPromise: Promise<boolean> = Promise.resolve(false);
      if (isLinked && currentGroupIdRef.current === gid) {
        if (linkedAfterStatus && !options?.forceLivePersonal) {
          let lastSyncedIso: string | null = null;
          try {
            lastSyncedIso = localStorage.getItem(`schedule:last_synced_at:${gid}`);
          } catch {}
          const lastMs = lastSyncedIso ? Date.parse(lastSyncedIso) : 0;
          const isGroupSyncStale = !Number.isFinite(lastMs) || lastMs <= 0 || Date.now() - lastMs >= 120_000;
          if (isGroupSyncStale) {
            personalPromise = syncClassroomQuietly(gid, weekStartStr).then(async (qRes) => {
              if (qRes.ok) {
                if (qRes.lastSyncedAt) checkAndRefreshScheduleIfUpdated(gid, qRes.lastSyncedAt);
                if (qRes.syncedChanged) invalidateScheduleCache();
                return true;
              }
              if (qRes.needsRelink) return false;
              return syncPersonalSubmissions(gid);
            });
          } else {
            personalPromise = syncPersonalSubmissions(gid, { maxCacheAgeSeconds: 45 });
          }
        } else {
          personalPromise = syncPersonalSubmissions(gid);
        }
      }

      const [res, personalOk] = await Promise.all([statusPromise, personalPromise]);
      if (reqGen !== accessGenerationRef.current || currentGroupIdRef.current !== gid) return;

      if (res) {
        if (Array.isArray(res.tasks) && res.tasks.length > 0) {
          groupFallbackTasks = res.tasks;
          try {
            localStorage.setItem(`schedule:classroom_group_tasks:${gid}`, JSON.stringify(res.tasks));
            pruneGroupAuxiliaryCaches([gid]);
          } catch {}
        }
        if (res.last_synced_at) {
          setClassroomLastSyncedAt(res.last_synced_at);
          checkAndRefreshScheduleIfUpdated(gid, res.last_synced_at);
          const prevMem = tasksMemoryCache.get(gid);
          if (prevMem) {
            tasksMemoryCache.set(gid, { tasks: prevMem.tasks, lastSyncedAt: res.last_synced_at });
          }
        }
        if (isLinked && res.requires_auth === false && !linkedAfterStatus) {
          linkedAfterStatus = true;
          try {
            localStorage.setItem("schedule:classroom_linked_group_id", String(gid));
            window.dispatchEvent(new Event("classroom-linked-change"));
            window.dispatchEvent(new Event("classroom-access-changed"));
          } catch {}
        } else if (
          isLinked &&
          res.requires_auth === true &&
          isLinkedToGroup(gid) &&
          !getClassroomSilentAuth().sessionToken
        ) {
          setClassroomNeedsRelink(true, "session_upgrade_required");
        }
        if (!linkedAfterStatus && groupFallbackTasks.length > 0) {
          setClassroomTasks((prev) => {
            const merged = mergeTasksLists(prev, groupFallbackTasks);
            tasksMemoryCache.set(gid, {
              tasks: merged,
              lastSyncedAt: res.last_synced_at ?? null,
            });
            return merged;
          });
        }

        if ((res as any).sync_in_progress && pollTimersRef.current.length === 0) {
          for (const delayMs of [2200, 5000]) {
            const timerId = setTimeout(() => {
              if (reqGen !== accessGenerationRef.current || currentGroupIdRef.current !== gid) return;
              invalidateGroupStatusCache();
              void api.classroom
                .groupStatus(gid)
                .then((pollRes) => {
                  if (!pollRes || reqGen !== accessGenerationRef.current || currentGroupIdRef.current !== gid) return;
                  if (pollRes.last_synced_at) {
                    setClassroomLastSyncedAt(pollRes.last_synced_at);
                    checkAndRefreshScheduleIfUpdated(gid, pollRes.last_synced_at);
                  }
                  if (!(pollRes as any).sync_in_progress) {
                    clearPollTimers();
                    invalidateScheduleCache();
                  }
                })
                .catch(() => {});
            }, delayMs);
            pollTimersRef.current.push(timerId);
          }
        }
      }

      if (isLinked && currentGroupIdRef.current === gid && !personalOk && groupFallbackTasks.length > 0) {
        const hasLocalPersonal = readCachedGroupTasks(gid).length > 0;
        if (!hasLocalPersonal) {
          setClassroomTasks((prev) => {
            const merged = prev.length > 0 ? mergeTasksLists(prev, groupFallbackTasks) : groupFallbackTasks;
            tasksMemoryCache.set(gid, {
              tasks: merged,
              lastSyncedAt: classroomLastSyncedAtRef.current,
            });
            return merged;
          });
        }
      }
      setInitialClassroomReady(true);
    },
    [isLinked, isLinkedToGroup, readCachedGroupTasks, weekStartStr, checkAndRefreshScheduleIfUpdated, clearPollTimers]
  );

  useEffect(() => {
    clearPollTimers();
    if (groupId) {
      const mem = tasksMemoryCache.get(groupId);
      const cached = mem ? mem.tasks : readCachedGroupTasks(groupId);
      if (cached.length > 0 && !mem) {
        tasksMemoryCache.set(groupId, { tasks: cached, lastSyncedAt: null });
        setClassroomTasks(cached);
      }
      void fetchClassroomTasks(groupId);
      return () => {
        clearPollTimers();
      };
    }
    setClassroomTasks([]);
    setClassroomLastSyncedAt(null);
    setInitialClassroomReady(true);
    return () => {
      clearPollTimers();
    };
  }, [groupId, readCachedGroupTasks, fetchClassroomTasks, clearPollTimers]);

  useEffect(() => {
    let lastClassroomVisibilitySync = 0;
    let lastReturnSyncAt = 0;
    const handleResumeSync = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!groupId) return;
      const now = Date.now();
      const returnedFromClassroom = isLinked && consumePendingClassroomReturn();
      if (returnedFromClassroom && now - lastReturnSyncAt >= 4_000) {
        lastReturnSyncAt = now;
        lastClassroomVisibilitySync = now;
        returnSyncPendingToastRef.current = true;
        void syncPersonalSubmissions(groupId).then((ok) => {
          if (!ok) returnSyncPendingToastRef.current = false;
        });
        return;
      }
      const minIntervalMs = isLinked ? 15_000 : 45_000;
      if (now - lastClassroomVisibilitySync >= minIntervalMs) {
        lastClassroomVisibilitySync = now;
        void fetchClassroomTasks(groupId, { forceLivePersonal: isLinked });
      }
    };
    const liveInterval =
      typeof globalThis.setInterval === "function"
        ? globalThis.setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState === "visible" && groupId) {
              void fetchClassroomTasks(groupId, { forceLivePersonal: isLinked });
            }
          }, 120_000)
        : null;
    document.addEventListener("visibilitychange", handleResumeSync);
    window.addEventListener("focus", handleResumeSync);
    return () => {
      if (liveInterval !== null && typeof globalThis.clearInterval === "function") {
        globalThis.clearInterval(liveInterval);
      }
      document.removeEventListener("visibilitychange", handleResumeSync);
      window.removeEventListener("focus", handleResumeSync);
    };
  }, [groupId, isLinked, fetchClassroomTasks]);

  useEffect(() => {
    const handleClassroomSynced = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      const isSilent = Boolean(detail?.is_silent);
      if (!isSilent && detail?.group_id && detail.group_id !== groupId) {
        setGroupId(detail.group_id);
      }
      const targetGid = detail?.group_id ?? groupId;
      const incoming = !isSilent && Array.isArray(detail?.personal_tasks)
        ? detail.personal_tasks
        : Array.isArray(detail?.tasks)
          ? detail.tasks
          : null;

      if (incoming && (!isSilent || !detail?.group_id || detail.group_id === groupId)) {
        const skipSilentGroupOverwrite = isSilent && isLinkedToGroup(targetGid) && readCachedGroupTasks(targetGid).length > 0;
        if (!skipSilentGroupOverwrite) {
          setClassroomTasks((prev) => {
            const next = !isSilent ? incoming : mergeTasksLists(prev, incoming);
            if (targetGid) {
              tasksMemoryCache.set(targetGid, {
                tasks: next,
                lastSyncedAt: detail?.last_synced_at ?? classroomLastSyncedAtRef.current,
              });
            }
            return next;
          });
        }
      }
      if (detail?.last_synced_at) {
        setClassroomLastSyncedAt(detail.last_synced_at);
      } else if (!isSilent && groupId) {
        void fetchClassroomTasks(groupId);
      }
    };
    window.addEventListener("classroom-synced", handleClassroomSynced);
    return () => window.removeEventListener("classroom-synced", handleClassroomSynced);
  }, [groupId, fetchClassroomTasks, setGroupId, isLinkedToGroup, readCachedGroupTasks]);

  const handleToolbarClassroomSynced = useCallback(
    (detectedId: number | null, tasks?: any[], lastSynced?: string | null, isSilent?: boolean) => {
      if (!isSilent && !returnTarget && detectedId && detectedId !== groupId) {
        setGroupId(detectedId);
      }
      const targetGid = detectedId ?? groupId;
      if (tasks && Array.isArray(tasks)) {
        const skipSilentGroupOverwrite =
          Boolean(isSilent) && isLinkedToGroup(targetGid) && readCachedGroupTasks(targetGid).length > 0;
        if (!skipSilentGroupOverwrite) {
          setClassroomTasks((prev) => {
            const next = !isSilent ? tasks : mergeTasksLists(prev, tasks);
            if (targetGid) {
              tasksMemoryCache.set(targetGid, {
                tasks: next,
                lastSyncedAt: lastSynced ?? classroomLastSyncedAtRef.current,
              });
              if (isSilent) {
                try {
                  localStorage.setItem(`schedule:classroom_group_tasks:${targetGid}`, JSON.stringify(next));
                } catch {}
              }
            }
            return next;
          });
        }
      }
      if (lastSynced) {
        setClassroomLastSyncedAt(lastSynced);
      }
    },
    [returnTarget, groupId, setGroupId, isLinkedToGroup, readCachedGroupTasks]
  );

  const allTasks = useMemo(
    () =>
      aggregateClassroomTasks({
        mode,
        week,
        classroomTasks,
        isLinked,
        submissions,
        personalTeachers,
        selectedSubgroup: settings.defaultSubgroup,
        personalSubgroup,
      }),
    [mode, week, classroomTasks, isLinked, submissions, personalTeachers, settings.defaultSubgroup, personalSubgroup]
  );

  const sidebarTaskGroups = useTaskGroups(
    enableSidebarTaskGroups ? allTasks : EMPTY_TASKS,
    "week",
    weekAnchorDate,
    currentWeekNumber,
    isLinked,
    DEFAULT_TASK_FILTERS
  );

  const overdueCount = useMemo(
    () =>
      countOverdueClassroomTasks(
        allTasks,
        isLinked,
        KYIV_DATE_FMT.format(getKyivInitialWeekAnchor())
      ),
    [allTasks, isLinked]
  );

  useEffect(() => {
    setOverdueCount(isLinked ? overdueCount : 0);
  }, [isLinked, overdueCount, setOverdueCount]);

  return {
    isLinked,
    classroomLastSyncedAt,
    formattedSyncTime,
    hasGroupTaskAccess,
    personalTeachers,
    personalSubgroup,
    initialClassroomReady,
    allTasks,
    sidebarTaskGroups,
    guideTaskGroups: sidebarTaskGroups,
    handleToolbarClassroomSynced,
  };
}
