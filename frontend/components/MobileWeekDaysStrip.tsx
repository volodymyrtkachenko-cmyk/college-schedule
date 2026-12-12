"use client";

import { memo, useMemo } from "react";
import { ScheduleResponse } from "../lib/api";
import { DayLoad } from "./schedule/DayLoad";
import { formatKyivDateIso } from "../lib/date";
import { addDaysToCalendarIso } from "../lib/calendarDate";

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт"];

interface MobileWeekDaysStripProps {
  weekAnchorDate: Date;
  selectedDayIndex: number;
  onSelectDay: (index: number) => void;
  isCurrentWeek: boolean;
  todayIso: string;
  week?: ScheduleResponse[];
}

export const MobileWeekDaysStrip = memo(function MobileWeekDaysStrip({
  weekAnchorDate,
  selectedDayIndex,
  onSelectDay,
  isCurrentWeek,
  todayIso,
  week,
}: MobileWeekDaysStripProps) {
  const days = useMemo(() => {
    const anchorIso = formatKyivDateIso(weekAnchorDate);
    return [0, 1, 2, 3, 4].map((offset) => {
      const dateIso = addDaysToCalendarIso(anchorIso, offset);
      const dayNum = Number(dateIso.slice(8, 10));
      const daySchedule = week?.find((s) => s.date === dateIso);
      return {
        offset,
        weekday: WEEKDAYS[offset],
        dayNum,
        dateIso,
        isToday: isCurrentWeek && dateIso === todayIso,
        daySchedule,
      };
    });
  }, [weekAnchorDate, isCurrentWeek, todayIso, week]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const target = Math.min(4, Math.max(0, index + (e.key === "ArrowLeft" ? -1 : 1)));
    onSelectDay(target);
    e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Дні тижня"
      className="relative z-10 flex min-h-[44px] w-full items-stretch border-b border-sys-border/60 bg-sys-card select-none"
    >
      {/* Sliding hairline indicator at bottom */}
      <div
        aria-hidden="true"
        className="absolute bottom-0 left-0 h-[2px] bg-sys-accent rounded-full transition-transform duration-base [transition-timing-function:var(--ease-desktop-panel)] transform-gpu motion-reduce:transition-none"
        style={{
          width: "20%",
          transform: `translate3d(${selectedDayIndex * 100}%, 0, 0)`,
        }}
      />

      {days.map((day) => {
        const isSelected = selectedDayIndex === day.offset;
        return (
          <button
            key={day.offset}
            type="button"
            role="tab"
            aria-selected={isSelected}
            aria-controls="day-pager-content"
            tabIndex={isSelected ? 0 : -1}
            onClick={() => onSelectDay(day.offset)}
            onKeyDown={(e) => handleKeyDown(e, day.offset)}
            className={`relative flex min-h-[44px] w-1/5 flex-col items-center justify-center py-1 transition-colors duration-150 active:scale-[0.96] motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sys-accent ${
              isSelected
                ? "text-sys-text-primary font-bold"
                : "text-sys-text-secondary hover:text-sys-text-primary"
            }`}
          >
            <span className="text-xs font-semibold leading-tight">
              {day.weekday}
            </span>
            <div className="relative flex flex-col items-center justify-center mt-0.5">
              <span className={`text-[13px] leading-tight ${isSelected ? "font-bold text-sys-text-primary" : "font-medium text-sys-text-secondary"}`}>
                {day.dayNum}
              </span>
              <DayLoad day={day.daySchedule} />
            </div>
          </button>
        );
      })}
    </div>
  );
});
