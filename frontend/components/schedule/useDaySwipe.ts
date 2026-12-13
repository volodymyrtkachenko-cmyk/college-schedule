"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent, type TouchEvent } from "react";
import { computeMobileSwipeEntryOffset, daySwipeDirection } from "../../lib/motion";

const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;
const translate = (x: number) => `translate3d(${x}px, 0, 0)`;

interface Gesture {
  x: number;
  y: number;
  started: number;
  lastX: number;
  lastTime: number;
  velocity: number;
  base: number;
  offset: number;
  horizontal: boolean;
}

interface SwipeOptions {
  dayKey: string;
  daySlideDir: number;
  shouldReduceMotion: boolean;
  next?: () => void;
  previous?: () => void;
}

export function useDaySwipe({ dayKey, daySlideDir, shouldReduceMotion, next, previous }: SwipeOptions) {
  const stageRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const animation = useRef<Animation | null>(null);
  const release = useRef<{ direction: -1 | 1; offset: number } | null>(null);
  const blockTapUntil = useRef(0);
  const lastDay = useRef(dayKey);

  const stop = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    animation.current?.cancel();
    animation.current = null;
    gesture.current = null;
    release.current = null;
  }, []);

  const settle = useCallback((x: number, entering: boolean) => {
    const el = stageRef.current;
    if (!el) return;
    el.style.transform = "";
    el.style.willChange = "";
    if (!x || shouldReduceMotion || !el.animate) return;
    const motion = el.animate(
      [{ transform: translate(x), opacity: entering ? 0.85 : 1 }, { transform: translate(0), opacity: 1 }],
      { duration: entering ? 165 : 185, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    animation.current = motion;
    motion.onfinish = () => {
      if (animation.current === motion) animation.current = null;
    };
  }, [shouldReduceMotion]);

  useLayout(() => stop, [stop]);
  useLayout(() => {
    const changed = lastDay.current !== dayKey;
    if (!changed && !shouldReduceMotion) return;
    lastDay.current = dayKey;
    const swipe = release.current;
    stop();
    const direction = swipe?.direction ?? (daySlideDir > 0 ? 1 : daySlideDir < 0 ? -1 : 0);
    settle(changed ? computeMobileSwipeEntryOffset(direction, swipe?.offset) : 0, true);
  }, [dayKey, daySlideDir, shouldReduceMotion, stop, settle]);

  const onTouchCancel = () => {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = null;
    if (!drag.horizontal) return;
    stop();
    settle(drag.offset, false);
  };

  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) return onTouchCancel();
    const target = event.target;
    if (!(target instanceof Element) || target.closest("dialog, [role=dialog]")) return;
    const scrollable = target.closest(".overflow-x-auto, .overflow-x-scroll, [data-scroll-x]");
    if (scrollable && scrollable.scrollWidth > scrollable.clientWidth) return;

    // Taps and vertical scrolling leave any ongoing animation alone.
    const { clientX: x, clientY: y } = event.touches[0];
    blockTapUntil.current = 0;
    const started = performance.now();
    gesture.current = { x, y, started, lastX: x, lastTime: started, velocity: 0,
      base: 0, offset: 0, horizontal: false };
  };

  const onTouchMove = (event: TouchEvent) => {
    const drag = gesture.current;
    const el = stageRef.current;
    if (!drag || !el) return;
    if (event.touches.length !== 1) return onTouchCancel();
    const { clientX, clientY } = event.touches[0];
    const dx = clientX - drag.x;
    const dy = clientY - drag.y;
    if (!drag.horizontal) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 8) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.25) return onTouchCancel();
      drag.horizontal = true;
      if (animation.current) {
        const transform = getComputedStyle(el).transform;
        if (transform !== "none" && typeof DOMMatrixReadOnly !== "undefined") {
          drag.base = new DOMMatrixReadOnly(transform).m41;
        }
        animation.current.cancel();
        animation.current = null;
      }
      if (!shouldReduceMotion) el.style.willChange = "transform";
    }

    const now = performance.now();
    if (now - drag.lastTime > 4) {
      drag.velocity = (clientX - drag.lastX) / (now - drag.lastTime);
      drag.lastX = clientX;
      drag.lastTime = now;
    }
    if (shouldReduceMotion) return;
    // Limit travel without a hard stop on wide screens.
    const offset = drag.base + 125 * Math.tanh(dx / 180);
    drag.offset = (offset < 0 ? next : previous)
      ? offset
      : Math.sign(offset) * Math.min(44, Math.abs(offset) * 0.35);
    if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        el.style.transform = translate(drag.offset);
      });
    }
  };

  const onTouchEnd = (event: TouchEvent) => {
    const drag = gesture.current;
    if (!drag?.horizontal || !event.changedTouches.length) return onTouchCancel();
    blockTapUntil.current = performance.now() + 350;
    const { clientX, clientY } = event.changedTouches[0];
    const now = performance.now();
    const direction = daySwipeDirection(clientX - drag.x, clientY - drag.y,
      now - drag.started, now - drag.lastTime < 90 ? drag.velocity : 0);
    const move = direction > 0 ? next : previous;
    if (!direction || !move) return onTouchCancel();

    stop();
    release.current = { direction, offset: drag.offset };
    // Also restore position if navigation is declined or waits on another week.
    settle(drag.offset, false);
    move();
  };

  const onClickCapture = (event: MouseEvent) => {
    if (event.detail === 0 || performance.now() >= blockTapUntil.current) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return { stageRef, handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, onClickCapture } };
}
