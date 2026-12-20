"use client";

import { ChevronDownIcon, LightbulbIcon } from "@/components/ui/Icons";
import { ThemeMorphButton } from "@/components/ui/ThemeMorphButton";
import type { HeaderLearningModeData } from "../../lib/schedule";
import type { MobileTab } from "../../lib/useMobileNav";
import { PeriodIcon, type getPeriodMeta } from "../SchedulePeriodCard";

type PeriodBadgeMeta = ReturnType<typeof getPeriodMeta>;

interface MobileChromeProps {
  mode: "student" | "teacher";
  mobileTab: MobileTab;
  view: "today" | "week";
  onView: (view: "today" | "week") => void;
  currentName?: string;
  isTeacherUnlocked: boolean;
  resolvedTheme?: "light" | "dark";
  canNavigatePrevWeek: boolean;
  canNavigateNextWeek: boolean;
  compactWeekRange: string;
  currentWeekNumber: number | null;
  weekType: string;
  headerLearningModeData: HeaderLearningModeData | null;
  activeWeekPeriodMeta: PeriodBadgeMeta | null;
  onOpenContextModal: () => void;
  onOpenTeacherPinModal: () => void;
  onShiftWeekPreservingDay: (offset: number) => void;
  onOpenDatePicker: () => void;
  onOpenWeekTypeSheet: () => void;
  onToggleTheme?: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  onOpenGuideHub: () => void;
}

export function MobileChrome({
  mode,
  mobileTab, view, onView,
  currentName,
  isTeacherUnlocked,
  resolvedTheme = "dark",
  canNavigatePrevWeek,
  canNavigateNextWeek,
  compactWeekRange,
  currentWeekNumber,
  weekType,
  headerLearningModeData,
  activeWeekPeriodMeta,
  onOpenContextModal,
  onOpenTeacherPinModal,
  onShiftWeekPreservingDay,
  onOpenDatePicker,
  onOpenWeekTypeSheet,
  onToggleTheme,
  onOpenGuideHub,
}: MobileChromeProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-sys-border bg-sys-card pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] lg:hidden">
      {/* Tier 1 (min-h-14): [ДФКР Група ▾]   ‹ 19–25 жовт. ›   [💡] */}
      <div className="flex min-h-[3.5rem] items-center justify-between px-2.5 sm:px-3 py-1 gap-1 sm:gap-1.5 overflow-x-clip">
        {/* Left: Brand + Context Selector */}
        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <a
            href="https://kre.dp.ua/"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden sm:flex items-center shrink-0 hover:opacity-85 transition-opacity"
            title="Дніпровський фаховий коледж радіоелектроніки"
          >
            <span className="rounded bg-sys-accent/15 px-1.5 py-0.5 text-[11px] font-black uppercase tracking-wider text-sys-accent border border-sys-accent/20">
              ДФКР
            </span>
          </a>
          <button
            type="button"
            onClick={onOpenContextModal}
            aria-haspopup="dialog"
            // Доступне імʼя починається з видимого тексту (WCAG 2.5.3 «Label in Name») і називає поточний вибір.
            aria-label={
              currentName
                ? `${mode === "student" ? "Група" : "Викладач"}: ${currentName} — змінити групу або викладача`
                : "Обрати групу або викладача"
            }
            className={`flex min-h-[44px] h-11 sm:h-10 items-center gap-1 rounded-xl hover:bg-sys-bg px-1 text-[13px] font-bold text-sys-text-primary hover:border-sys-accent/60 active:scale-95 transition-colors duration-fast ease-smooth truncate shrink-0 ${
              mode === "teacher" && !isTeacherUnlocked
                ? "max-w-[96px] min-[390px]:max-w-[116px] sm:max-w-[175px]"
                : "max-w-[98px] min-[390px]:max-w-[120px] sm:max-w-[200px]"
            }`}
          >
            <span className="truncate">
              {currentName || (mode === "student" ? "Група" : "Викладач")}
            </span>
            <ChevronDownIcon className="h-3.5 w-3.5 text-sys-text-muted shrink-0" />
          </button>
          {mode === "teacher" && !isTeacherUnlocked && (
            <button
              type="button"
              onClick={onOpenTeacherPinModal}
              className="flex min-h-[44px] min-w-[44px] h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl hover:bg-sys-bg text-sys-text-secondary hover:text-sys-accent transition-colors duration-fast ease-smooth active:scale-95 shrink-0"
              title="Вхід для викладача (PIN)"
              aria-label="Вхід для викладача (PIN)"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            </button>
          )}
        </div>

        {/* Center: Week Navigator & week type info */}
        {mobileTab === "tasks" ? (
          <div className="flex flex-col items-center justify-center flex-1 min-w-0 overflow-hidden">
            <span className="text-sm font-bold text-sys-text-primary truncate">Завдання</span>
          </div>
        ) : mobileTab === "settings" ? (
          <div className="flex flex-col items-center justify-center flex-1 min-w-0 overflow-hidden">
            <span className="text-sm font-bold text-sys-text-primary truncate">Налаштування</span>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center flex-1 min-w-0 overflow-hidden">
            <div className="flex items-center justify-center gap-0.5 max-w-full">
              <button
                type="button"
                disabled={!canNavigatePrevWeek}
                data-week-offset={-1}
                onClick={() => onShiftWeekPreservingDay(-1)}
                aria-label="Попередній тиждень"
                className="relative after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] flex h-7 w-7 min-[400px]:w-8 sm:h-8 sm:w-10 items-center justify-center rounded-lg text-sys-text-secondary hover:text-sys-text-primary hover:bg-sys-bg active:scale-90 transition-colors duration-fast ease-smooth shrink-0 disabled:opacity-30 disabled:pointer-events-none"
              >
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>

              <button
                type="button"
                onClick={onOpenDatePicker}
                aria-label={compactWeekRange ? `${compactWeekRange} — обрати дату в календарі` : "Обрати дату в календарі"}
                title="Відкрити календар для вибору дати"
                className="flex items-center justify-center gap-1 min-h-6 px-1 sm:px-1.5 py-0.5 rounded-lg hover:bg-sys-bg text-center truncate min-w-0 max-w-[140px] sm:max-w-[185px] transition-colors active:scale-95 cursor-pointer"
              >
                <span className="text-[11px] min-[400px]:text-xs sm:text-[13px] font-bold text-sys-text-primary block truncate leading-tight whitespace-nowrap">
                  {compactWeekRange}
                </span>
                <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="hidden min-[400px]:inline shrink-0 text-sys-accent opacity-90">
                  <rect width="18" height="18" x="3" y="4" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
              </button>

              <button
                type="button"
                disabled={!canNavigateNextWeek}
                data-week-offset={1}
                onClick={() => onShiftWeekPreservingDay(1)}
                aria-label="Наступний тиждень"
                className="relative after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] flex h-7 w-7 min-[400px]:w-8 sm:h-8 sm:w-10 items-center justify-center rounded-lg text-sys-text-secondary hover:text-sys-text-primary hover:bg-sys-bg active:scale-90 transition-colors duration-fast ease-smooth shrink-0 disabled:opacity-30 disabled:pointer-events-none"
              >
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            </div>

            <button
              type="button"
              onClick={onOpenWeekTypeSheet}
              className="min-h-6 flex items-center justify-center gap-1 text-[10px] sm:text-[11px] text-sys-text-muted hover:text-sys-text-secondary leading-none py-0.5 px-1 rounded whitespace-nowrap max-w-full overflow-hidden cursor-pointer"
            >
              {currentWeekNumber ? (
                <span className="shrink-0 whitespace-nowrap">
                  {currentWeekNumber} <span className="sm:hidden">тиж.</span><span className="hidden sm:inline">тиждень</span>
                </span>
              ) : null}
              {weekType !== "both" && (
                <>
                  {currentWeekNumber ? <span aria-hidden="true" className="shrink-0">·</span> : null}
                  <span className="inline-flex items-center gap-0.5 whitespace-nowrap truncate">
                    <span className="underline decoration-dotted underline-offset-2 truncate">
                      {weekType === "numerator" ? "чисельник" : "знаменник"}
                    </span>
                    <span className="hidden sm:inline text-[10px] shrink-0">ⓘ</span>
                  </span>
                </>
              )}
              {headerLearningModeData && (
                <span className="hidden sm:inline-flex items-center gap-1 whitespace-nowrap">
                  {(currentWeekNumber || weekType !== "both") && <span aria-hidden="true">·</span>}
                  <span className="font-semibold text-sys-text-secondary whitespace-nowrap">
                    {headerLearningModeData.baseLabel}
                  </span>
                </span>
              )}
              {activeWeekPeriodMeta && (
                <>
                  {(currentWeekNumber || weekType !== "both") && <span aria-hidden="true" className="shrink-0">·</span>}
                  <span className="inline-flex items-center gap-0.5 font-semibold text-violet-700 dark:text-violet-400 shrink-0 max-w-[76px] sm:max-w-none truncate">
                    <PeriodIcon periodType={activeWeekPeriodMeta.periodType} className="h-3 w-3 shrink-0" />
                    <span className="truncate">{activeWeekPeriodMeta.shortLabel}</span>
                  </span>
                </>
              )}
            </button>
          </div>
        )}

        {/* The guide is also available in the small-screen actions sheet. */}
        <div className={`flex items-center gap-1 shrink-0 ${mode === "teacher" && !isTeacherUnlocked && mobileTab === "schedule" ? "max-[379px]:hidden" : ""}`}>
          {mobileTab === "schedule" && <button type="button"
            className="hidden sm:block min-h-11 px-3 rounded-xl bg-sys-bg text-sm font-semibold text-sys-accent"
            onClick={() => onView(view === "today" ? "week" : "today")}>
            {view === "today" ? "Тиждень" : "День"}
          </button>}
          {onToggleTheme && (
            <ThemeMorphButton
              resolvedTheme={resolvedTheme}
              onToggleTheme={onToggleTheme}
              iconSize={16}
              className="flex min-h-[44px] min-w-[44px] h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded-xl hover:bg-sys-bg text-sys-text-secondary hover:text-sys-text-primary hover:border-sys-accent/60 active:scale-95 transition-colors duration-fast ease-smooth cursor-pointer shrink-0"
            />
          )}
          <button
            type="button"
            onClick={onOpenGuideHub}
            aria-label="Гід та довідник можливостей"
            title="Гід та довідник"
            className={`${mobileTab === "schedule" ? "hidden sm:flex" : "flex"} size-11 items-center justify-center rounded-xl text-sys-text-secondary hover:bg-sys-bg active:scale-95 transition-colors shrink-0`}
          >
            <LightbulbIcon className="h-[18px] w-[18px]" />
          </button>
        </div>
      </div>
    </header>
  );
}
