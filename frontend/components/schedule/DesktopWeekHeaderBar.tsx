"use client";

import type { HeaderLearningModeData } from "../../lib/schedule";
import { PeriodIcon, type getPeriodMeta } from "../SchedulePeriodCard";
import { LearningModeBadge } from "./LearningModeBadge";

type PeriodBadgeMeta = ReturnType<typeof getPeriodMeta>;

interface DesktopWeekHeaderBarProps {
  actions?: React.ReactNode;
  weekRange: string;
  currentWeekNumber: number | null;
  weekType: string;
  learningModeBadge?: HeaderLearningModeData | null;
  activeWeekPeriodMeta: PeriodBadgeMeta | null;
}

export function DesktopWeekHeaderBar({
  actions,
  weekRange,
  currentWeekNumber,
  weekType,
  learningModeBadge = null,
  activeWeekPeriodMeta,
}: DesktopWeekHeaderBarProps) {
  return (
    <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl bg-sys-card p-3 sm:px-4 sm:py-3 border border-sys-border shadow-xs">
      <div className="text-[13px] sm:text-sm font-medium text-sys-text-primary flex flex-wrap items-center gap-2">
        {currentWeekNumber ? (
          <>
            <span className="font-bold text-sys-text-primary">
              {currentWeekNumber}-й навчальний тиждень
            </span>
            {weekType !== "both" && (
              <span
                title={
                  weekType === "numerator"
                    ? "Чисельник — непарний тиждень навчального графіка"
                    : "Знаменник — парний тиждень навчального графіка"
                }
                className="inline-flex items-center rounded-md border border-sys-border bg-sys-bg px-2 py-0.5 text-xs font-semibold text-sys-text-secondary cursor-help"
              >
                {weekType === "numerator" ? "Чисельник" : "Знаменник"}
              </span>
            )}
            <span className="text-sys-text-muted">•</span>
            <span className="text-sys-text-secondary font-medium">{weekRange}</span>
          </>
        ) : (
          <>
            <span className="font-bold text-sys-text-primary">{weekRange}</span>
            {weekType !== "both" && (
              <span
                title={
                  weekType === "numerator"
                    ? "Чисельник — непарний тиждень навчального графіка"
                    : "Знаменник — парний тиждень навчального графіка"
                }
                className="inline-flex items-center rounded-md border border-sys-border bg-sys-bg px-2 py-0.5 text-xs font-semibold text-sys-text-secondary cursor-help"
              >
                {weekType === "numerator" ? "Чисельник" : "Знаменник"}
              </span>
            )}
          </>
        )}
        {learningModeBadge && (
          <LearningModeBadge data={learningModeBadge} />
        )}
        {activeWeekPeriodMeta && (
          <>
            <span className="text-sys-text-muted">•</span>
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border shadow-xs ${activeWeekPeriodMeta.badgeTone}`}>
              <PeriodIcon periodType={activeWeekPeriodMeta.periodType} className="w-3.5 h-3.5 shrink-0" />
              <span>{activeWeekPeriodMeta.title}</span>
            </span>
          </>
        )}
      </div>
      {actions}
    </div>
  );
}
