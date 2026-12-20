"use client";

import type React from "react";

import type { ReturnTarget } from "./useScheduleSelection";

interface ScheduleLoadingSkeletonProps {
  rows: number;
}

export function ScheduleLoadingSkeleton({ rows }: ScheduleLoadingSkeletonProps) {
  // Повторює геометрію картки пари (колонка часу + назва/викладач), щоб після
  // завантаження контент не «стрибав». Один відблиск на картку, без пульсації.
  return (
    <div className="space-y-3" role="status" aria-busy="true" aria-label="Завантаження розкладу">
      {Array.from({ length: rows }, (_, i) => i).map((index) => (
        <div
          key={index}
          style={{ "--skeleton-index": index } as React.CSSProperties}
          className="skeleton-card flex items-start gap-3 sm:gap-5 rounded-2xl border border-sys-border/60 bg-sys-card/70 px-4 py-4"
        >
          <div className="flex w-[3.7rem] sm:w-[5.5rem] shrink-0 flex-col gap-1.5 border-r border-sys-border/50 pr-2">
            <div className="skeleton-bar h-5 w-11 sm:w-14" />
            <div className="skeleton-bar h-3.5 w-9 sm:w-11" data-tone="soft" />
            <div className="skeleton-bar mt-1 h-3 w-10" data-tone="soft" />
          </div>
          <div className="flex flex-1 flex-col gap-2.5 pt-0.5">
            <div className="skeleton-bar h-4" style={{ width: `${62 - (index % 3) * 9}%` }} />
            <div className="skeleton-bar h-3.5" data-tone="soft" style={{ width: `${38 + (index % 2) * 10}%` }} />
          </div>
        </div>
      ))}
      <span className="sr-only">Завантажую розклад…</span>
    </div>
  );
}

interface ScheduleErrorStateProps {
  error: string;
  variant: "mobile" | "desktop";
  returnTarget: ReturnTarget | null;
  onRetry: () => void;
  onReturnBack: () => void;
}

export function ScheduleErrorState({
  error,
  variant,
  returnTarget,
  onRetry,
  onReturnBack,
}: ScheduleErrorStateProps) {
  const isDesktop = variant === "desktop";
  return (
    <div
      className={`rounded-2xl border border-sys-border bg-sys-card text-center space-y-3 ${
        isDesktop ? "p-8 max-w-xl mx-auto" : "p-6"
      }`}
    >
      {/* role="alert": скрінрідер озвучує помилку одразу, кнопки лишаються поза live-регіоном. */}
      <div role="alert" className="space-y-3">
        <p
          className={
            isDesktop
              ? "text-base font-semibold text-sys-text-primary"
              : "text-sm font-medium text-sys-text-primary"
          }
        >
          {error}
        </p>
        <p className={isDesktop ? "text-xs sm:text-sm text-sys-text-secondary" : "text-xs text-sys-text-secondary"}>
          Оберіть іншу групу чи викладача або спробуйте ще раз.
        </p>
      </div>
      <div className={`flex items-center justify-center ${isDesktop ? "gap-3 pt-2" : "gap-2 pt-1"}`}>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-xl bg-sys-accentSolid px-4 py-2 text-xs font-semibold text-sys-onAccent hover:opacity-90 active:scale-95 transition-opacity cursor-pointer"
        >
          Спробувати ще раз
        </button>
        {returnTarget && (
          <button
            type="button"
            onClick={onReturnBack}
            className={`rounded-xl border border-sys-border bg-sys-bg py-2 text-xs font-semibold text-sys-text-primary hover:border-sys-accent/50 transition-colors cursor-pointer ${
              isDesktop ? "px-4" : "px-3.5"
            }`}
          >
            {isDesktop ? `← Повернутися до ${returnTarget.label}` : `← До ${returnTarget.label}`}
          </button>
        )}
      </div>
    </div>
  );
}
