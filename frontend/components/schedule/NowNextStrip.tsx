"use client";

import { memo, useSyncExternalStore } from "react";
import type { ScheduleResponse } from "../../lib/api";
import { ensureSharedKyivNowSnapshot, subscribeKyivNow } from "../../lib/lesson-card/kyivClock";
import { describeNowNext, formatClock, resolveNowNext } from "../../lib/schedule/nowNext";
import { formatPlural, formatRoom } from "../../lib/format";

function jumpToLesson(key: string) {
  // Під час анімації зміни дня в DOM може бути й «вихідна» копія картки — беремо активну.
  const cards = Array.from(document.querySelectorAll<HTMLElement>(`[data-lesson-key="${CSS.escape(key)}"]`));
  const card = cards.find((el) => !el.closest(".desktop-lesson-exit")) ?? cards[0];
  if (!card) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.focus({ preventScroll: true });
  card.scrollIntoView({ block: "center", behavior: reduce ? "instant" : "smooth" });
}

const subscribeToKyivNow = (onChange: () => void) => subscribeKyivNow(() => onChange());
const getServerNow = () => null;

/**
 * Смужка «Зараз / Далі» над парами сьогоднішнього дня: відлік до початку,
 * перерва чи поточна пара, наступна пара з аудиторією та прогрес проміжку.
 * Ховається для інших днів і після останньої пари.
 */
export const NowNextStrip = memo(function NowNextStrip({ day }: { day: ScheduleResponse }) {
  // Сервер і гідратація бачать null (HTML не залежить від часу). Але коли смужка монтується
  // вже на клієнті (звичайний випадок: розклад рендериться після гідратації), час відомий одразу —
  // смужка зʼявляється в першому ж кадрі й не зсуває картки вниз (раніше давала CLS ≈ 0,03–0,07).
  const now = useSyncExternalStore(subscribeToKyivNow, ensureSharedKyivNowSnapshot, getServerNow);

  const state = resolveNowNext(day, now);
  if (!state) return null;

  const headline = describeNowNext(state);
  const isLive = state.status === "live";
  const next = state.next;
  const room = next?.room ? formatRoom(next.room) : null;
  const showBar = state.status !== "before";

  return (
    <div
      className="now-next-enter mb-2.5 rounded-xl border border-sys-border/60 bg-sys-card/70 px-3.5 pt-2.5 pb-2"
      data-status={state.status}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-sys-accent tabular-nums">
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full bg-current ${isLive ? "live-dot-settle" : "opacity-70"}`}
          />
          <span className="truncate">{headline}</span>
        </span>
        <span className="shrink-0 text-sys-text-secondary">
          {state.status === "before"
            ? `${formatPlural(state.lessonsLeft, "пара", "пари", "пар")} сьогодні`
            : state.lessonsLeft > 0
              ? `ще ${formatPlural(state.lessonsLeft, "пара", "пари", "пар")}`
              : "остання пара"}
        </span>
      </div>

      {next && (
        <button
          type="button"
          onClick={() => jumpToLesson(next.key)}
          className="mt-1 flex w-full min-h-9 items-baseline gap-1.5 rounded-lg text-left text-sm transition-colors duration-fast hover:text-sys-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-sys-accent"
          // Імʼя кнопки — її видимий текст (WCAG 2.5.3); дію пояснює прихований хвіст.
        >
          <span className="shrink-0 font-semibold text-sys-text-secondary tabular-nums">
            {state.status === "before" ? "Перша" : "Далі"} о {formatClock(next.start)}
          </span>
          {/* Назва предмета має пріоритет: довга аудиторія («Лабораторія …») раніше була shrink-0,
              витісняла предмет до нуля й вилазила за край смужки на 390px. */}
          <span className="min-w-[40%] flex-1 truncate font-semibold text-sys-text-primary">{next.subject}</span>
          {room && <span className="min-w-0 max-w-[45%] shrink truncate text-xs text-sys-text-secondary">· {room}</span>}
          <span className="sr-only">, перейти до пари {next.lessonNumber}</span>
        </button>
      )}

      {showBar && (
        <div aria-hidden="true" className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-sys-accent/15">
          <div
            className="h-full w-full origin-left bg-sys-accent transition-transform duration-slow ease-smooth transform-gpu motion-reduce:transition-none"
            style={{ transform: `scaleX(${state.fraction})` }}
          />
        </div>
      )}
    </div>
  );
});
