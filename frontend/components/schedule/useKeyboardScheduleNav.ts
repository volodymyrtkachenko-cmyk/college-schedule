"use client";

import { useEffect, useRef } from "react";

interface UseKeyboardScheduleNavParams {
  view: "today" | "week";
  mode?: "student" | "teacher";
  isAnyModalOpen: boolean;
  onOpenContextModal: () => void;
  onFindLesson?: () => void;
  onJumpToToday: () => void;
  onViewChange: (nextView: "today" | "week") => void;
  onPrevDay: () => void;
  onNextDay: () => void;
  onShiftWeek: (offset: number) => void;
  onSetSubgroup: (subgroup: 1 | 2 | "all") => void;
}

function hasOpenModalInDom(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]'));
}

/**
 * Registers desktop keyboard shortcuts (Ctrl+K, /, T, D, W, 1/2/0, ArrowLeft/ArrowRight).
 */
export function useKeyboardScheduleNav({
  view,
  mode = "student",
  isAnyModalOpen,
  onOpenContextModal,
  onFindLesson,
  onJumpToToday,
  onViewChange,
  onPrevDay,
  onNextDay,
  onShiftWeek,
  onSetSubgroup,
}: UseKeyboardScheduleNavParams) {
  const actionsRef = useRef({
    view,
    mode,
    isAnyModalOpen,
    onOpenContextModal,
    onFindLesson,
    onJumpToToday,
    onViewChange,
    onPrevDay,
    onNextDay,
    onShiftWeek,
    onSetSubgroup,
  });
  actionsRef.current = {
    view,
    mode,
    isAnyModalOpen,
    onOpenContextModal,
    onFindLesson,
    onJumpToToday,
    onViewChange,
    onPrevDay,
    onNextDay,
    onShiftWeek,
    onSetSubgroup,
  };

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const {
        view: curView,
        mode: curMode,
        isAnyModalOpen: modalOpen,
        onOpenContextModal: openContextModal,
        onFindLesson: findLesson,
        onJumpToToday: jumpToToday,
        onViewChange: changeView,
        onPrevDay: prevDay,
        onNextDay: nextDay,
        onShiftWeek: shiftWeek,
        onSetSubgroup: setSubgroup,
      } = actionsRef.current;

      if (modalOpen || hasOpenModalInDom()) return;

      if (!e.altKey && (e.metaKey || e.ctrlKey) && (e.code === "KeyK" || e.key.toLowerCase() === "k")) {
        if (e.shiftKey && !findLesson) return;
        e.preventDefault();
        if (e.shiftKey) findLesson?.();
        else openContextModal();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          (activeEl as HTMLElement).isContentEditable)
      ) {
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        openContextModal();
        return;
      }

      if (e.key === "t" || e.key === "T" || e.key === "е" || e.key === "Е") {
        e.preventDefault();
        jumpToToday();
        return;
      }

      if (e.key === "d" || e.key === "D" || e.key === "в" || e.key === "В") {
        e.preventDefault();
        changeView("today");
        return;
      }
      if (e.key === "w" || e.key === "W" || e.key === "ц" || e.key === "Ц") {
        e.preventDefault();
        changeView("week");
        return;
      }

      if (curMode !== "teacher") {
        if (e.key === "1") {
          setSubgroup(1);
          return;
        }
        if (e.key === "2") {
          setSubgroup(2);
          return;
        }
        if (e.key === "0") {
          setSubgroup("all");
          return;
        }
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (curView === "today") {
          prevDay();
        } else {
          shiftWeek(-1);
        }
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (curView === "today") {
          nextDay();
        } else {
          shiftWeek(1);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
