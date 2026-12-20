import { m } from "framer-motion";
import type { ComponentProps, ReactNode } from "react";
import { useDesktopMotionEnabled } from "../../lib/useViewportTier";
import type { ScheduleResponse } from "../../lib/api";
import { ScheduleDay } from "../ScheduleDay";
import { ScheduleWeekGrid } from "../ScheduleWeekGrid";
import { DesktopScheduleSidebar } from "./DesktopScheduleSidebar";
import { DesktopFocusDaySwitcher } from "./DesktopFocusDaySwitcher";
import { DesktopWeekHeaderBar } from "./DesktopWeekHeaderBar";
import { NowNextStrip } from "./NowNextStrip";
import type { useScheduleSelection } from "./useScheduleSelection";

type Sidebar = ComponentProps<typeof DesktopScheduleSidebar>;
type Props = Pick<Sidebar,"mode"|"groupId"|"weekStartStr"|"desktopSidebarTab"|"hasGroupTaskAccess"|"isLinked"|
  "sidebarTaskGroups"|"formattedSyncTime"|"allTasks"|"shouldReduceMotion"> & {
  sel: ReturnType<typeof useScheduleSelection>;
  actions: ReactNode;
  focusRequest: ReactNode;
  effectiveDay: ScheduleResponse;
  week: ScheduleResponse[];
  teacherId: number | null;
  handleOpenSubjectHub: Sidebar["onOpenSubjectHub"];
  handleToolbarClassroomSynced: Sidebar["onClassroomSynced"];
  setDesktopSidebarTab: Sidebar["onChangeSidebarTab"];
  isCurrentWeek: boolean;
};

export function DesktopScheduleView({ sel, actions, mode, shouldReduceMotion, week, effectiveDay,
  handleOpenSubjectHub, focusRequest, teacherId, groupId, weekStartStr, handleToolbarClassroomSynced,
  desktopSidebarTab, hasGroupTaskAccess, isLinked, sidebarTaskGroups, formattedSyncTime, allTasks,
  setDesktopSidebarTab, isCurrentWeek }: Props) {
  const desktopMotion = useDesktopMotionEnabled();
  const weekHeaderNode = (
    <DesktopWeekHeaderBar
      actions={actions}
      weekRange={sel.weekRange}
      currentWeekNumber={sel.currentWeekNumber}
      weekType={sel.weekType}
      learningModeBadge={sel.headerLearningModeData}
      activeWeekPeriodMeta={sel.activeWeekPeriodMeta}
    />
  );

  const desktopViewContent =
    sel.view === "today" ? (
      <div className="w-full min-w-0 flex items-start justify-center overflow-x-clip">
        <div
          className={`w-full ${mode === "teacher" ? "max-w-[880px]" : "max-w-[760px]"} min-w-0`}
        >
          <DesktopFocusDaySwitcher
            actions={actions}
            visible={sel.isFocusEffective}
            shouldReduceMotion={shouldReduceMotion}
            mode={mode}
            currentWeekNumber={sel.currentWeekNumber}
            weekType={sel.weekType}
            weekRange={sel.weekRange}
            learningModeBadge={sel.headerLearningModeData}
            week={week}
            weekDaysMini={sel.weekDaysMini}
            selectedDayIndex={sel.selectedDayIndex}
            todayActualIso={sel.todayActualIso}
            onToggleFocusMode={sel.toggleFocusMode}
            onSelectDayIndex={sel.handleSelectDayIndex}
          />

          {sel.isAutoSelectedWeekendDay && (
            <p className="mb-1 text-sm text-sys-text-secondary">
              Сьогодні вихідний · показано найближчий навчальний день
            </p>
          )}

          {effectiveDay?.date === sel.todayActualIso && !sel.isWeekend && (
            <NowNextStrip key={effectiveDay.date} day={effectiveDay} />
          )}

          <div className="relative w-full">
            <ScheduleDay
              schedule={effectiveDay}
              isToday={
                effectiveDay?.date === sel.todayActualIso &&
                !sel.isWeekend
              }
              scheduleMode={mode}
              onQuickJump={sel.handleQuickJump}
              onOpenSubjectHub={handleOpenSubjectHub}
              hideHeaderOnMobile={false}
              actions={!sel.isFocusEffective && actions}
              hideDayTitle={sel.isFocusEffective}
              focusRequest={focusRequest}
              currentTeacherId={mode === "teacher" ? teacherId : null}
              currentTeacherName={mode === "teacher" ? (sel.selectedTeacher?.name ?? null) : null}
              shouldReduceMotion={shouldReduceMotion}
              animateOnMount={sel.hasMotionInteracted}
              daySlideDir={sel.daySlideDir}
              dayMotionSeq={sel.dayMotionSeq}
              learningModeBadge={sel.headerLearningModeData}
            />
          </div>
        </div>

        <DesktopScheduleSidebar
            isCurrentWeek={isCurrentWeek}
            onChangeWeek={isCurrentWeek ? () => sel.shiftWeekPreservingDay(1) : sel.resetWeekPreservingDay}
            canChangeWeek={!isCurrentWeek || sel.canNavigateNextWeek}
          visible={!sel.isFocusEffective}
          shouldReduceMotion={shouldReduceMotion}
          mode={mode}
          groupId={groupId}
          currentGroupName={mode === "student" ? (sel.currentName ?? null) : null}
          weekStartStr={weekStartStr}
          onClassroomSynced={handleToolbarClassroomSynced}
          currentWeekNumber={sel.currentWeekNumber}
          weekType={sel.weekType}
          weekRange={sel.weekRange}
          weekDaysMini={sel.weekDaysMini}
          selectedDayIndex={sel.selectedDayIndex}
          todayActualIso={sel.todayActualIso}
          desktopSidebarTab={desktopSidebarTab}
          hasGroupTaskAccess={hasGroupTaskAccess}
          isLinked={isLinked}
          sidebarTaskGroups={sidebarTaskGroups}
          formattedSyncTime={formattedSyncTime}
          allTasks={allTasks}
          week={week}
          onToggleFocusMode={sel.toggleFocusMode}
          onSelectDayIndex={sel.handleSelectDayIndex}
          onChangeSidebarTab={setDesktopSidebarTab}
          onOpenSubjectHub={handleOpenSubjectHub}
        />
      </div>
    ) : (
      <div className="w-full min-w-0">
        {desktopMotion ? (
          <m.div
            initial={sel.hasMotionInteracted ? { opacity: 0, y: -10 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              y: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
              opacity: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
            }}
          >
            {weekHeaderNode}
          </m.div>
        ) : (
          weekHeaderNode
        )}
        <ScheduleWeekGrid
          week={week}
          todayDate={sel.todayActualIso}
          scheduleMode={mode}
          canEdit={false}
          onQuickJump={sel.handleQuickJump}
          onOpenSubjectHub={handleOpenSubjectHub}
          currentTeacherId={mode === "teacher" ? teacherId : null}
          currentTeacherName={mode === "teacher" ? (sel.selectedTeacher?.name ?? null) : null}
          onSelectDay={sel.handleSelectDayFromWeek}
          weekSlideDir={sel.weekSlideDir}
          animateOnMount={sel.hasMotionInteracted}
        />
      </div>
    );

  if (desktopMotion) {
    return (
      <m.div
        key={sel.view}
        initial={
          sel.hasMotionInteracted
            ? { opacity: 0, y: sel.view === "week" ? 10 : 8 }
            : false
        }
        animate={{
          opacity: 1,
          y: 0,
          transition: {
            opacity: { duration: 0.18, ease: [0.22, 1, 0.36, 1] },
            y: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
          },
        }}
        className="w-full"
      >
        {desktopViewContent}
      </m.div>
    );
  }

  return (
    <div key={sel.view} className="w-full">
      {desktopViewContent}
    </div>
  );
}
