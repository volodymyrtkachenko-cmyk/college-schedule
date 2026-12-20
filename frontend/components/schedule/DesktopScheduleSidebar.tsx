"use client";

import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ScheduleResponse } from "../../lib/api";
import { buildNeutralSampleTask, openTaskDetailModal, type SubjectHubTarget, type WeekDayMini } from "../../lib/schedule";
import { formatTaskWord, type TaskGroupsResult } from "../../lib/useTaskGroups";
import { ClassroomSyncButton } from "../ClassroomSyncButton";
import type { FullTaskItem } from "../TaskCardItem";
import { DesktopDaySelector } from "./DesktopDaySelector";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const preloadTasksBoardChunk = () => {
  void import("../MobileTasksView");
};

const preloadGradesChunk = () => {
  void import("../GradesView");
};

const TasksTodoBoard = dynamic(() => import("../MobileTasksView").then((m) => m.TasksTodoBoard), { ssr: false });
const GradesView = dynamic(() => import("../GradesView").then((m) => m.GradesView), { ssr: false });

interface DesktopScheduleSidebarProps {
  visible: boolean;
  isCurrentWeek: boolean;
  canChangeWeek: boolean;
  onChangeWeek: () => void;
  shouldReduceMotion: boolean;
  mode: "student" | "teacher";
  groupId: number | null;
  currentGroupName?: string | null;
  weekStartStr: string;
  currentWeekNumber: number | null;
  weekType: string;
  weekRange: string;
  weekDaysMini: WeekDayMini[];
  selectedDayIndex: number;
  todayActualIso: string;
  desktopSidebarTab: "tasks" | "grades";
  hasGroupTaskAccess: boolean;
  isLinked: boolean;
  sidebarTaskGroups: TaskGroupsResult;
  formattedSyncTime: string | null;
  allTasks: FullTaskItem[];
  week?: ScheduleResponse[];
  onToggleFocusMode: () => void;
  onSelectDayIndex: (index: number) => void;
  onChangeSidebarTab: (tab: "tasks" | "grades") => void;
  onClassroomSynced: (
    detectedId: number | null,
    tasks?: any[],
    lastSynced?: string | null,
    isSilent?: boolean
  ) => void;
  onOpenSubjectHub?: (target: SubjectHubTarget) => void;
}

export function DesktopScheduleSidebar({
  visible, isCurrentWeek, onChangeWeek, canChangeWeek,
  shouldReduceMotion,
  mode,
  groupId,
  currentGroupName = null,
  weekStartStr,
  currentWeekNumber,
  weekType,
  weekRange,
  weekDaysMini,
  selectedDayIndex,
  todayActualIso,
  desktopSidebarTab,
  hasGroupTaskAccess,
  isLinked,
  sidebarTaskGroups,
  formattedSyncTime,
  allTasks,
  week,
  onToggleFocusMode,
  onSelectDayIndex,
  onChangeSidebarTab,
  onClassroomSynced,
  onOpenSubjectHub,
}: DesktopScheduleSidebarProps) {
  const [tasksMounted, setTasksMounted] = useState(() => desktopSidebarTab === "tasks");
  const [gradesMounted, setGradesMounted] = useState(() => desktopSidebarTab === "grades");
  if (desktopSidebarTab === "tasks" && !tasksMounted) setTasksMounted(true);
  if (desktopSidebarTab === "grades" && !gradesMounted) setGradesMounted(true);

  const [prevSidebarTab, setPrevSidebarTab] = useState(desktopSidebarTab);
  const [tabSlideDir, setTabSlideDir] = useState<"next" | "prev" | null>(null);
  if (desktopSidebarTab !== prevSidebarTab) {
    setTabSlideDir(desktopSidebarTab === "grades" ? "next" : "prev");
    setPrevSidebarTab(desktopSidebarTab);
  }

  const [prevVisible, setPrevVisible] = useState(visible);
  const [hasAnimatedToggle, setHasAnimatedToggle] = useState(false);
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!hasAnimatedToggle) setHasAnimatedToggle(true);
  }

  const sidebarRef = useRef<HTMLElement | null>(null);
  const tasksPanelRef = useRef<HTMLDivElement | null>(null);
  const gradesPanelRef = useRef<HTMLDivElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    const asideEl = sidebarRef.current;
    if (asideEl) {
      if (!visible) asideEl.setAttribute("inert", "");
      else asideEl.removeAttribute("inert");
    }
  }, [visible]);

  useIsomorphicLayoutEffect(() => {
    const tasksEl = tasksPanelRef.current;
    if (tasksEl) {
      if (desktopSidebarTab !== "tasks") tasksEl.setAttribute("inert", "");
      else tasksEl.removeAttribute("inert");
    }
    const gradesEl = gradesPanelRef.current;
    if (gradesEl) {
      if (desktopSidebarTab !== "grades") gradesEl.setAttribute("inert", "");
      else gradesEl.removeAttribute("inert");
    }
  }, [desktopSidebarTab, tasksMounted, gradesMounted, hasGroupTaskAccess]);

  useEffect(() => {
    if (!visible || mode !== "student" || !hasGroupTaskAccess) return;
    let idleId: number | null = null;
    let timerId: number | null = null;
    const preload = () => {
      preloadTasksBoardChunk();
      preloadGradesChunk();
    };
    if (typeof window !== "undefined" && "requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(preload, { timeout: 1400 });
    } else {
      timerId = globalThis.setTimeout(preload, 600) as unknown as number;
    }
    return () => {
      if (idleId !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
      if (timerId !== null) globalThis.clearTimeout(timerId);
    };
  }, [visible, mode, hasGroupTaskAccess]);

  return (
    <aside
      ref={sidebarRef}
      data-visible={visible ? "true" : "false"}
      data-animated={hasAnimatedToggle ? "true" : undefined}
      data-reduced-motion={shouldReduceMotion ? "true" : undefined}
      aria-hidden={!visible}
      className="desktop-sidebar-shell hidden lg:block shrink-0"
    >
      <div className="desktop-sidebar-track flex flex-col gap-6 sticky top-[72px]">
        {/* Week & Navigator Card */}
        <div className="desktop-sidebar-card desktop-sidebar-card-1 rounded-2xl border border-sys-border bg-sys-card p-5 shadow-sm">
          {/* Рядок 1: номер і тип тижня + кнопка фокусу; рядок 2: діапазон дат + «Наступний».
              Раніше все стояло в одному рядку, і на 1280–1440px «чисельник» відривався від «•». */}
          <div className="pb-3.5 border-b border-sys-border/50 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex min-w-0 items-center gap-x-1.5 whitespace-nowrap text-xs font-bold uppercase tracking-wider text-sys-text-muted">
                <span className="truncate">{currentWeekNumber ? `${currentWeekNumber} ТИЖДЕНЬ` : "РОЗКЛАД"}</span>
                {weekType !== "both" && (
                  <>
                    <span aria-hidden="true">•</span>
                    <span
                      title={
                        weekType === "numerator"
                          ? "Чисельник — непарний тиждень навчального графіка"
                          : "Знаменник — парний тиждень навчального графіка"
                      }
                      className="lowercase font-medium text-sys-text-secondary cursor-help underline decoration-dotted underline-offset-2"
                    >
                      {weekType === "numerator" ? "чисельник" : "знаменник"}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={onToggleFocusMode}
                title="Фокус на розкладі (приховати панелі)"
                aria-label="Фокус на розкладі (приховати панелі)"
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-sys-border bg-sys-bg text-sys-text-secondary hover:text-sys-accent hover:border-sys-accent/40 transition-colors shrink-0 cursor-pointer"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect width="18" height="18" x="3" y="3" rx="2" />
                  <path d="M15 3v18" />
                  <path d="m11 15-3-3 3-3" />
                </svg>
              </button>
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 min-w-0">
              <h2 className="min-w-0 text-base xl:text-lg font-semibold text-sys-text-primary leading-snug [text-wrap:balance]">
                {weekRange}
              </h2>
              <button type="button" onClick={onChangeWeek} disabled={!canChangeWeek}
                className="min-h-10 shrink-0 rounded-xl px-2 text-xs font-semibold text-sys-accent hover:bg-sys-bg disabled:opacity-50">
                {isCurrentWeek ? "Наступний →" : "Цей тиждень"}
              </button>
            </div>
          </div>

          <div className="mt-4">
            <DesktopDaySelector
              week={week}
              days={weekDaysMini}
              selectedDayIndex={selectedDayIndex}
              todayActualIso={todayActualIso}
              shouldReduceMotion={shouldReduceMotion}
              onSelectDayIndex={onSelectDayIndex}
            />
          </div>
        </div>

        {(mode === "student" || hasGroupTaskAccess) && (
          <div className="desktop-sidebar-card desktop-sidebar-card-2 rounded-2xl border border-sys-border bg-sys-card p-5 shadow-sm">
            <div className={hasGroupTaskAccess ? "pb-3 border-b border-sys-border/50" : ""}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-purple-600 dark:text-purple-400">
                    <path d="M16 4h2a2 2 0 0 1 2 2v14l-8-4-8 4V6a2 2 0 0 1 2-2h2" />
                    <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
                  </svg>
                  <h2 className="text-sm font-bold uppercase tracking-wider text-sys-text-primary">
                    Classroom
                  </h2>
                </div>

                {hasGroupTaskAccess && (
                  <div
                    role="group"
                    aria-label="Розділ Classroom"
                    style={
                      {
                        "--seg-cols": 2,
                        "--seg-index": desktopSidebarTab === "grades" ? 1 : 0,
                      } as React.CSSProperties
                    }
                    className="ui-seg-lg relative grid min-h-[30px] grid-cols-2 items-stretch rounded-lg border border-sys-border bg-sys-bg text-xs shadow-xs isolate select-none shrink-0"
                  >
                    <div
                      aria-hidden="true"
                      className={`ui-seg-slider pointer-events-none z-0 bg-sys-accentSolid shadow-xs transform-gpu ${
                        shouldReduceMotion
                          ? ""
                          : "transition-transform duration-page [transition-timing-function:var(--ease-desktop-panel)]"
                      }`}
                    />
                    <button
                      type="button"
                      aria-pressed={desktopSidebarTab === "tasks"}
                      onPointerEnter={preloadTasksBoardChunk}
                      onFocus={preloadTasksBoardChunk}
                      onClick={() => onChangeSidebarTab("tasks")}
                      className={`ui-seg-pill relative z-10 flex items-center justify-center px-2.5 py-1 font-semibold transition-colors duration-150 cursor-pointer text-center active:scale-[0.98] ${
                        desktopSidebarTab === "tasks"
                          ? "text-white font-bold"
                          : "text-sys-text-secondary hover:text-sys-text-primary"
                      }`}
                    >
                      <span className="relative z-10 whitespace-nowrap">Завдання</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={desktopSidebarTab === "grades"}
                      onPointerEnter={preloadGradesChunk}
                      onFocus={preloadGradesChunk}
                      onClick={() => onChangeSidebarTab("grades")}
                      className={`ui-seg-pill relative z-10 flex items-center justify-center px-2.5 py-1 font-semibold transition-colors duration-150 cursor-pointer text-center active:scale-[0.98] ${
                        desktopSidebarTab === "grades"
                          ? "text-white font-bold"
                          : "text-sys-text-secondary hover:text-sys-text-primary"
                      }`}
                    >
                      <span className="relative z-10 whitespace-nowrap">Оцінки</span>
                    </button>
                  </div>
                )}
              </div>

              {((desktopSidebarTab === "tasks" && hasGroupTaskAccess) || (mode === "student" && groupId)) && (
                <div className="mt-2 flex items-center justify-between gap-2 text-xs text-sys-text-secondary min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0 truncate">
                    {desktopSidebarTab === "tasks" && hasGroupTaskAccess ? (
                      <>
                        <span className="truncate">
                          {isLinked
                            ? `Активних: ${sidebarTaskGroups.activeCount}`
                            : `Усього: ${sidebarTaskGroups.totalCount} ${formatTaskWord(sidebarTaskGroups.totalCount)}`}
                        </span>
                        {formattedSyncTime && (
                          <span className="shrink-0 text-sys-text-muted">• {formattedSyncTime}</span>
                        )}
                      </>
                    ) : (
                      <span className="truncate text-sys-text-muted">
                        {isLinked ? "Синхронізація активна" : "Завдання й оцінки"}
                      </span>
                    )}
                  </div>

                  {mode === "student" && groupId && (
                    <ClassroomSyncButton
                      compact
                      listenGlobalTrigger={false}
                      currentGroupId={groupId}
                      weekStart={weekStartStr}
                      onSynced={onClassroomSynced}
                    />
                  )}
                </div>
              )}
            </div>

            {!hasGroupTaskAccess ? (
              <div className="mt-2 text-xs leading-relaxed text-sys-text-secondary">
                {mode === "student" && (
                  <>
                    <p>Для доступу потрібна пошта @kre.dp.ua своєї групи.</p>
                    <button type="button" data-testid="open-demo-task-modal"
                      className="mt-1 py-1 font-medium text-sys-accent hover:underline"
                      onClick={() => openTaskDetailModal({ task: buildNeutralSampleTask(week, currentGroupName), groupId })}>
                      Переглянути приклад завдання
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div className="mt-4">
                {tasksMounted && (
                  <div
                    ref={tasksPanelRef}
                    data-inactive={desktopSidebarTab !== "tasks"}
                    data-slide-dir={tabSlideDir ?? undefined}
                    aria-hidden={desktopSidebarTab !== "tasks"}
                    className="spa-tab-panel"
                  >
                    <TasksTodoBoard
                      tasks={allTasks}
                      isLinked={isLinked}
                      week={week}
                      groupId={groupId}
                      layoutPrefix="desktop-sidebar-tasks"
                    />
                  </div>
                )}
                {gradesMounted && (
                  <div
                    ref={gradesPanelRef}
                    data-inactive={desktopSidebarTab !== "grades"}
                    data-slide-dir={tabSlideDir ?? undefined}
                    aria-hidden={desktopSidebarTab !== "grades"}
                    className="spa-tab-panel"
                  >
                    <GradesView
                      tasks={allTasks}
                      isLinked={isLinked}
                      groupId={groupId}
                      onSyncClassroom={() =>
                        window.dispatchEvent(new CustomEvent("trigger-classroom-sync"))
                      }
                      onOpenSubjectHub={
                        onOpenSubjectHub
                          ? (subjectName) =>
                              onOpenSubjectHub({
                                subjectId: null,
                                subjectName,
                                groupId,
                              })
                          : undefined
                      }
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
