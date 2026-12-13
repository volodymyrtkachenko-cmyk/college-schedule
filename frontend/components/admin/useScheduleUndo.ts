"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { invalidateScheduleCache } from "../../lib/hooks";
import { useToast } from "../ToastProvider";
import {
  AdminUndoAction,
  isAdminUndoShortcut,
  popUndoAction,
  pushUndoAction,
  reverseBatchMoveItems,
} from "../../lib/admin/scheduleUndo";

export function useScheduleUndo(hasOpenModal: boolean) {
  const { showToast: setToast } = useToast();
  const [undoStack, setUndoStack] = useState<AdminUndoAction[]>([]);
  const [undoing, setUndoing] = useState(false);
  const undoStackRef = useRef<AdminUndoAction[]>([]);
  undoStackRef.current = undoStack;
  const undoInFlightRef = useRef(false);

  const recordUndo = useCallback((action: AdminUndoAction) => {
    setUndoStack((prev) => pushUndoAction(prev, action));
  }, []);

  const handleUndo = useCallback(async () => {
    if (undoInFlightRef.current) return;
    const { action, rest } = popUndoAction(undoStackRef.current);
    if (!action) return;

    undoInFlightRef.current = true;
    setUndoing(true);
    try {
      switch (action.kind) {
        case "cancel":
          await api.dated.restore({
            group_id: action.groupId,
            date: action.date,
            lesson_number: action.lessonNumber,
          });
          break;
        case "restore":
          await api.dated.cancel({
            group_id: action.groupId,
            date: action.date,
            lesson_number: action.lessonNumber,
          });
          break;
        case "move":
          await api.dated.move({
            source_group_id: action.targetGroupId,
            source_date: action.targetDate,
            source_lesson_number: action.targetLessonNumber,
            target_group_id: action.sourceGroupId,
            target_date: action.sourceDate,
            target_lesson_number: action.sourceLessonNumber,
          });
          break;
        case "move_event":
          await api.events.update(action.eventId, {
            event_date: action.prevDate,
            lesson_number: action.prevLessonNumber,
            start_time: action.prevStartTime,
          });
          break;
        case "swap":
          await api.dated.swap({
            first_group_id: action.firstGroupId,
            first_date: action.firstDate,
            first_lesson_number: action.firstLessonNumber,
            second_group_id: action.secondGroupId,
            second_date: action.secondDate,
            second_lesson_number: action.secondLessonNumber,
          });
          break;
        case "remove_replacement":
          await api.dated.removeReplacement({
            group_id: action.groupId,
            date: action.date,
            lesson_number: action.lessonNumber,
          });
          break;
        case "restore_replacement":
          await api.dated.replace({
            group_id: action.groupId,
            date: action.date,
            lesson_number: action.lessonNumber,
            subject_id: action.subjectId,
            teacher_id: action.teacherId,
            second_teacher_id: action.secondTeacherId,
            room: action.room,
          });
          break;
        case "batch_move":
          await api.dated.batch({
            action: "move",
            items: reverseBatchMoveItems(action.items),
            skip_conflicts: false,
          });
          break;
        case "toggle_shortened_day": {
          const session = await api.auth.ensureAuthenticated();
          await api.settings.shortenedDays.toggle(action.date, session.access_token);
          break;
        }
      }
      setUndoStack(rest);
      invalidateScheduleCache();
      setToast(`Скасовано: ${action.label}`, "success");
    } catch (err) {
      setToast(err instanceof Error ? err.message : "Не вдалося скасувати останню дію.", "error");
    } finally {
      undoInFlightRef.current = false;
      setUndoing(false);
    }
  }, [setToast]);

  useEffect(() => {
    const onUndoKeyDown = (e: KeyboardEvent) => {
      if (hasOpenModal || undoStackRef.current.length === 0) return;
      if (!isAdminUndoShortcut(e)) return;
      e.preventDefault();
      void handleUndo();
    };
    window.addEventListener("keydown", onUndoKeyDown);
    return () => window.removeEventListener("keydown", onUndoKeyDown);
  }, [hasOpenModal, handleUndo]);

  return { undoStack, undoing, recordUndo, handleUndo };
}
