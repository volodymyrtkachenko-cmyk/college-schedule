/**
 * Unified motion tokens and pure choreography helpers aligned with the desktop
 * compact/focus benchmark (`--ease-desktop-panel` / `--ease-desktop-exit`).
 * Zero overshoot: immediate start with smooth exponential deceleration.
 */

export const DURATION_FAST = 0.15;
export const DURATION_BASE = 0.24;
export const DURATION_SLOW = 0.28;
export const DURATION_PANEL = 0.34;
export const DURATION_SHELL = 0.46;

export const DESKTOP_DAY_EXIT_MS = 180;
export const DESKTOP_DAY_EXIT_STAGGER_MS = 12;
export const DESKTOP_DAY_ENTER_DELAY_MS = 65;
export const DESKTOP_DAY_ENTER_MS = 340;
export const DESKTOP_DAY_ENTER_STAGGER_MS = 18;
export const DESKTOP_DAY_STAGE_HEIGHT_MS = 420;
export const DESKTOP_DAY_EXIT_CLEANUP_MS =
  DESKTOP_DAY_EXIT_MS + 5 * DESKTOP_DAY_EXIT_STAGGER_MS + 10;

export const EASE_SMOOTH = [0.22, 1, 0.36, 1] as const;
export const EASE_EXIT = [0.32, 0, 0.24, 1] as const;
export const EASE_OUT = [0.4, 0, 1, 1] as const;

export const transitionFast = {
  duration: DURATION_FAST,
  ease: EASE_SMOOTH,
};

export const transitionBase = {
  duration: DURATION_BASE,
  ease: EASE_SMOOTH,
};

export const transitionSlow = {
  duration: DURATION_SLOW,
  ease: EASE_SMOOTH,
};

export const transitionPanel = {
  duration: DURATION_PANEL,
  ease: EASE_SMOOTH,
};

/**
 * Clamp stagger index so bottom rows of long lists never lag behind.
 */
export function clampStaggerIndex(index: number, cap = 5): number {
  if (!Number.isFinite(index) || index <= 0) return 0;
  return Math.min(Math.floor(index), Math.max(0, cap));
}

/**
 * Resolve signed navigation direction (-1 backward, 1 forward, 0 unchanged)
 * across scalar indices or chronologically sortable ISO dates.
 */
export function resolveNetDirection(
  prevValue: number | string | null | undefined,
  nextValue: number | string | null | undefined
): -1 | 0 | 1 {
  if (prevValue == null || nextValue == null) return 0;
  if (typeof prevValue === "number" && typeof nextValue === "number") {
    if (nextValue > prevValue) return 1;
    if (nextValue < prevValue) return -1;
    return 0;
  }
  const prevStr = String(prevValue);
  const nextStr = String(nextValue);
  if (nextStr > prevStr) return 1;
  if (nextStr < prevStr) return -1;
  return 0;
}

/**
 * Compute starting horizontal pixel offset for incoming mobile day content so a
 * swipe release hands off smoothly into the new day without a visual jump.
 */
export function computeMobileSwipeEntryOffset(
  slideDir: -1 | 0 | 1,
  releasedOffsetPx = 0
): number {
  if (slideDir === 0) return 0;
  if (releasedOffsetPx !== 0) {
    const absRelease = Math.abs(releasedOffsetPx);
    const distance = Math.max(28, Math.min(72, 76 - absRelease * 0.42));
    return slideDir * Math.round(distance);
  }
  return slideDir * 22;
}

/** Ignore diagonal scrolling and stale velocity from a drag that ended in a pause. */
export function daySwipeDirection(dx: number, dy: number, elapsedMs: number, velocity: number): -1 | 0 | 1 {
  const distance = Math.abs(dx);
  if (distance <= Math.abs(dy) * 1.25) return 0;
  const flick = (elapsedMs < 280 && distance > 22) ||
    (distance > 18 && Math.abs(velocity) > 0.35 && velocity * dx > 0);
  if (distance <= 42 && !flick) return 0;
  return dx < 0 ? 1 : -1;
}

export interface DaySwitchChoreography {
  normalizedDir: -1 | 1;
  exitOffsetPx: number;
  enterOffsetPx: number;
  isShrinking: boolean;
  isExpanding: boolean;
  exitCleanupMs: number;
  stageHeightDurationMs: number;
}

/**
 * Compute coordinated two-phase handoff geometry and timings when switching
 * between two days on desktop (including days with differing lesson counts).
 */
export function computeDaySwitchChoreography(
  prevCount: number,
  nextCount: number,
  slideDir: number
): DaySwitchChoreography {
  const normalizedDir: -1 | 1 = slideDir < 0 ? -1 : 1;
  return {
    normalizedDir,
    exitOffsetPx: normalizedDir * -28,
    enterOffsetPx: normalizedDir * 28,
    isShrinking: nextCount < prevCount,
    isExpanding: nextCount > prevCount,
    exitCleanupMs: DESKTOP_DAY_EXIT_CLEANUP_MS,
    stageHeightDurationMs: DESKTOP_DAY_STAGE_HEIGHT_MS,
  };
}

/**
 * Standard content crossfade / subtle directional enter without bounce.
 */
export const contentFadeVariants = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: { duration: DURATION_BASE, ease: EASE_SMOOTH } },
  exit: { opacity: 0, transition: { duration: DURATION_FAST, ease: EASE_EXIT } },
};
