import type { ScheduleResponse } from "../api";
import type { FullTaskItem } from "../../components/TaskCardItem";
import type { PersonalSubmission } from "../classroomTaskFilter";
import {
  MANUAL_DONE_STATE,
  extractClassroomTaskKey,
  isCompletedTaskState,
  isOwnTask,
  sanitizeHttpUrl,
} from "../classroomTaskFilter";
import { KYIV_DATE_FMT } from "../date";
import {
  extractTeacherFromSubject,
  isValidTeacherName,
  normalizeSubjectName,
  pickMoreCompleteTeacherName,
  resolveCanonicalTeacherName,
} from "../format";
import {
  TaskDeadline,
  extractClassroomTasks,
  parseTaskDeadline,
  sortTasksByDeadline,
} from "../lesson-card";
import { normalizeTaskBrief } from "./priorityNavigator";

/**
 * Merges incoming Classroom tasks onto existing cached items without clobbering richer metadata/briefs
 * when an endpoint only supplies lightweight note-reconstructed fallback entries.
 */
export function mergeTasksLists(existing: any[], incoming: any[]): any[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return existing;
  if (!Array.isArray(existing) || existing.length === 0) return incoming;
  const map = new Map<string, any>();
  const resolveKey = (item: any): string | null => {
    const rawUrl = item?.alternate_link || item?.url;
    const taskKey = extractClassroomTaskKey(rawUrl);
    if (taskKey) return taskKey;
    const fallback = rawUrl || item?.id;
    return fallback ? String(fallback) : null;
  };
  for (const item of existing) {
    const key = resolveKey(item);
    if (key) map.set(key, item);
  }
  for (const item of incoming) {
    const key = resolveKey(item);
    if (!key) continue;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, item);
      continue;
    }
    if (item?.is_reconstructed) {
      map.set(key, {
        ...prev,
        ...item,
        subject: prev.subject || item.subject,
        course_name: prev.course_name || item.course_name,
        teacher: pickMoreCompleteTeacherName(prev.teacher, item.teacher),
        max_points: item.max_points ?? prev.max_points,
        creation_time: prev.creation_time ?? item.creation_time,
        created_at: prev.created_at ?? item.created_at,
        brief: item.brief ?? prev.brief ?? null,
      });
    } else {
      map.set(key, {
        ...prev,
        ...item,
        teacher: pickMoreCompleteTeacherName(prev.teacher, item.teacher),
        brief: item.brief !== undefined ? item.brief : prev.brief,
      });
    }
  }
  return Array.from(map.values());
}

/**
 * Aggregates week-bound lesson tasks and unlinked Classroom tasks, applying personal submission states.
 */
export function aggregateClassroomTasks(params: {
  mode: "student" | "teacher";
  week: ScheduleResponse[];
  classroomTasks: any[];
  isLinked: boolean;
  submissions: Record<string, PersonalSubmission>;
  personalTeachers: string[];
  selectedSubgroup?: 1 | 2 | "all" | null;
  personalSubgroup?: number | null;
}): FullTaskItem[] {
  const {
    mode,
    week,
    classroomTasks,
    isLinked,
    submissions,
    personalTeachers,
    selectedSubgroup,
    personalSubgroup,
  } = params;
  if (mode === "teacher") return [];

  const effSubgroup: 1 | 2 | null =
    selectedSubgroup === 1 || selectedSubgroup === 2
      ? selectedSubgroup
      : selectedSubgroup === "all"
      ? null
      : personalSubgroup === 1 || personalSubgroup === 2
      ? personalSubgroup
      : null;

  const tasks: FullTaskItem[] = [];
  const seenUrls = new Set<string>();
  const boundUrls = new Set<string>();
  const dualTeachersBySubject = new Map<string, string[]>();

  const globalTeacherPool: Array<string | null | undefined> = [
    ...(personalTeachers || []),
    ...(classroomTasks || []).flatMap((ct) => [ct?.teacher, ct?.teacher_name]),
    ...(week || []).flatMap((d) =>
      (d?.lessons || []).flatMap((l) => [l?.teacher_name, l?.teacher])
    ),
  ];

  if (week && week.length > 0) {
    for (const d of week) {
      if (!d.lessons) continue;
      for (const l of d.lessons) {
        const cleanSubjKey = normalizeSubjectName(l.subject_name || l.subject || "").toLowerCase();
        const lTeachers = [l.teacher_name, l.teacher]
          .filter(Boolean)
          .flatMap((v) => String(v).split(/\s*[,/]\s*/).map((s) => s.trim()).filter(Boolean));
        if (cleanSubjKey && lTeachers.length >= 2 && !dualTeachersBySubject.has(cleanSubjKey)) {
          dualTeachersBySubject.set(cleanSubjKey, lTeachers.slice(0, 2));
        }

        const extracted = extractClassroomTasks(l.note);
        for (const t of extracted) {
          const safeUrl = sanitizeHttpUrl(t.url);
          if (!safeUrl) continue;
          boundUrls.add(safeUrl);
          if (
            !isOwnTask(
              isLinked,
              submissions,
              safeUrl,
              t.teacher || (lTeachers.length === 1 ? lTeachers[0] : null),
              personalTeachers,
              t.title,
              effSubgroup,
              lTeachers.length >= 2 ? lTeachers.slice(0, 2) : undefined
            )
          ) {
            continue;
          }
          if (!seenUrls.has(safeUrl)) {
            seenUrls.add(safeUrl);

            const key = extractClassroomTaskKey(t.url);
            const matchedTask = classroomTasks?.find(
              (ct) => (ct.alternate_link || ct.url) === t.url || (ct.id && key && ct.id === key)
            );
            const personalSub = isLinked
              ? submissions[t.url] ||
                (key ? submissions[key] : null) ||
                (matchedTask?.id ? submissions[matchedTask.id] : null)
              : null;
            const effectiveState = personalSub ? personalSub.state : "NEW";
            const effectiveGrade = personalSub ? (personalSub.grade ?? null) : null;
            const effectiveMaxPoints =
              personalSub?.maxPoints ?? matchedTask?.max_points ?? matchedTask?.maxPoints ?? null;
            const isDone = isLinked && isCompletedTaskState(effectiveState);

            let deadline = t.deadline;
            if (isDone) {
              deadline = {
                ...t.deadline,
                isOverdue: false,
                statusText:
                  effectiveState === "RETURNED" && effectiveGrade != null
                    ? `Оцінка: ${effectiveGrade}/${effectiveMaxPoints || 100}`
                    : effectiveState === MANUAL_DONE_STATE
                    ? "Відмічено вручну"
                    : "Здано",
                badgeTone: "normal",
              };
            }

            const dueIso = t.deadline.date ? KYIV_DATE_FMT.format(t.deadline.date) : null;

            const rawCreated =
              (t as any).creationTime ??
              (t as any).creation_time ??
              (t as any).created_at ??
              matchedTask?.creation_time ??
              matchedTask?.created_at ??
              matchedTask?.creationTime ??
              null;

            const cleanSubj = normalizeSubjectName(l.subject_name || l.subject || "Дисципліна");
            const lessonTeacherParts = [l.teacher_name, l.teacher]
              .filter(Boolean)
              .flatMap((v) => String(v).split(/\s*[,/]\s*/).map((s) => s.trim()).filter(Boolean));
            const rawTaskTeacher =
              t.teacher ||
              matchedTask?.teacher ||
              matchedTask?.teacher_name ||
              (lessonTeacherParts.length === 1 ? lessonTeacherParts[0] : null);
            const canonicalTeacher =
              resolveCanonicalTeacherName(rawTaskTeacher, [
                matchedTask?.teacher,
                matchedTask?.teacher_name,
                ...lessonTeacherParts,
                ...globalTeacherPool,
              ]) ||
              l.teacher_name ||
              l.teacher;

            tasks.push({
              id: matchedTask?.id,
              title: t.title || "Завдання",
              subject: cleanSubj,
              teacher: canonicalTeacher,
              label: t.label,
              url: t.url,
              deadline,
              state: effectiveState,
              assignedGrade: effectiveGrade,
              maxPoints: effectiveMaxPoints,
              dueDateIso: dueIso,
              creationTime: rawCreated,
              creation_time: rawCreated,
              created_at: rawCreated,
              isBoundToWeek: true,
              brief: normalizeTaskBrief(matchedTask?.brief),
            });
          }
        }
      }
    }
  }

  if (classroomTasks && classroomTasks.length > 0) {
    for (const ct of classroomTasks) {
      const url = sanitizeHttpUrl(ct.alternate_link || ct.url);
      if (!url || seenUrls.has(url)) continue;
      const subjKey = normalizeSubjectName(ct.subject || ct.course_name || "").toLowerCase();
      const subjDualTeachers = subjKey ? dualTeachersBySubject.get(subjKey) : undefined;
      if (
        !isOwnTask(
          isLinked,
          submissions,
          url,
          ct.teacher,
          personalTeachers,
          ct.title,
          effSubgroup,
          subjDualTeachers
        )
      ) {
        continue;
      }
      seenUrls.add(url);

      const key = extractClassroomTaskKey(url);
      const personalSub = isLinked
        ? submissions[url] || (key ? submissions[key] : null) || (ct.id ? submissions[ct.id] : null)
        : null;
      const effectiveState = personalSub ? personalSub.state : "NEW";
      const effectiveGrade = personalSub ? (personalSub.grade ?? null) : null;
      const effectiveMaxPoints = personalSub?.maxPoints ?? ct.max_points ?? ct.maxPoints ?? null;
      const isDone = isLinked && isCompletedTaskState(effectiveState);

      let deadline: TaskDeadline;
      if (ct.due_date) {
        const parts = ct.due_date.split("-");
        deadline = parseTaskDeadline(`до ${parts[2]}.${parts[1]}`);
        if (isDone) {
          deadline.isOverdue = false;
          deadline.statusText =
            effectiveState === "RETURNED" && effectiveGrade != null
              ? `Оцінка: ${effectiveGrade}/${effectiveMaxPoints || 100}`
              : effectiveState === MANUAL_DONE_STATE
              ? "Відмічено вручну"
              : "Здано";
          deadline.badgeTone = "normal";
        }
      } else {
        deadline = {
          day: null,
          month: null,
          year: null,
          date: null,
          formattedDate: "",
          isOverdue: false,
          overdueDays: 0,
          isUrgent: false,
          statusText: isDone
            ? effectiveState === "RETURNED" && effectiveGrade != null
              ? `Оцінка: ${effectiveGrade}/${effectiveMaxPoints || 100}`
              : effectiveState === MANUAL_DONE_STATE
              ? "Відмічено вручну"
              : "Здано"
            : "",
          badgeTone: "normal",
        };
      }

      const rawSubj = ct.subject || ct.course_name || "";
      const cleanSubj = normalizeSubjectName(rawSubj) || "Дисципліна";
      const teacherFromRaw = extractTeacherFromSubject(rawSubj);
      const rawTeacherCandidate =
        (isValidTeacherName(ct.teacher) ? ct.teacher : null) ||
        (isValidTeacherName(ct.teacher_name) ? ct.teacher_name : null) ||
        teacherFromRaw ||
        (typeof ct.teacher === "string" && ct.teacher.trim() ? ct.teacher.trim() : null) ||
        (typeof ct.teacher_name === "string" && ct.teacher_name.trim() ? ct.teacher_name.trim() : null) ||
        null;
      const resolvedTeacher = resolveCanonicalTeacherName(rawTeacherCandidate, [
        ct.teacher,
        ct.teacher_name,
        teacherFromRaw,
        ...globalTeacherPool,
      ]);

      const rawCreated = ct.creationTime ?? ct.creation_time ?? ct.created_at ?? null;

      tasks.push({
        id: ct.id,
        title: ct.title || "Завдання",
        subject: cleanSubj,
        teacher: resolvedTeacher,
        label: ct.due_date ? `до ${ct.due_date}` : "",
        url,
        deadline,
        state: effectiveState,
        assignedGrade: effectiveGrade,
        maxPoints: effectiveMaxPoints,
        dueDateIso: ct.due_date,
        creationTime: rawCreated,
        creation_time: rawCreated,
        created_at: rawCreated,
        isBoundToWeek: boundUrls.has(url),
        brief: normalizeTaskBrief(ct.brief),
      });
    }
  }

  return sortTasksByDeadline(tasks);
}

/**
 * Counts unsubmitted tasks that are overdue or due before the current school week Monday.
 */
export function countOverdueClassroomTasks(
  tasks: FullTaskItem[],
  isLinked: boolean,
  actualMondayIso: string
): number {
  let count = 0;
  for (const t of tasks) {
    const isDone = isLinked && isCompletedTaskState(t.state);
    if (isDone) continue;
    const dueIso = t.dueDateIso || (t.deadline.date ? KYIV_DATE_FMT.format(t.deadline.date) : null);
    if (t.deadline.isOverdue || (dueIso && dueIso < actualMondayIso)) {
      count++;
    }
  }
  return count;
}
