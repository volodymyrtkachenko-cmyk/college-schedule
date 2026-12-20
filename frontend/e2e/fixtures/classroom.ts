import type { Page, Route } from "@playwright/test";
import { GROUPS, SUBJECTS, TEACHERS } from "./data";

/** Демо-завдання Google Classroom (вигадані, без реальних курсів). */
export const TASKS = {
  pending: {
    id: "e2e-task-pending",
    course_id: "e2e-course-web",
    course_name: SUBJECTS.web,
    subject: SUBJECTS.web,
    teacher: TEACHERS.web,
    title: "Лабораторна робота №7: адаптивна сітка",
    url: "https://classroom.google.com/c/ZTJlLXdlYg/a/ZTJlLXBlbmRpbmc/details",
    alternate_link: "https://classroom.google.com/c/ZTJlLXdlYg/a/ZTJlLXBlbmRpbmc/details",
    state: "CREATED",
    due_date: "2026-12-24",
    due_time: "23:59",
    creation_time: "2026-12-20T10:00:00Z",
    max_points: 10,
  },
  overdue: {
    id: "e2e-task-overdue",
    course_id: "e2e-course-web",
    course_name: SUBJECTS.web,
    subject: SUBJECTS.web,
    teacher: TEACHERS.web,
    title: "Практична робота №5: семантична верстка",
    url: "https://classroom.google.com/c/ZTJlLXdlYg/a/ZTJlLW92ZXJkdWU/details",
    alternate_link: "https://classroom.google.com/c/ZTJlLXdlYg/a/ZTJlLW92ZXJkdWU/details",
    state: "CREATED",
    due_date: "2026-12-17",
    due_time: "23:59",
    creation_time: "2026-12-10T10:00:00Z",
    max_points: 10,
  },
  done: {
    id: "e2e-task-done",
    course_id: "e2e-course-web",
    course_name: SUBJECTS.web,
    subject: SUBJECTS.web,
    teacher: TEACHERS.web,
    title: "Тест №3: CSS Flexbox",
    url: "https://classroom.google.com/c/ZTJlLXdlYg/a/ZTJlLWRvbmU/details",
    alternate_link: "https://classroom.google.com/c/ZTJlLXdlYg/a/ZTJlLWRvbmU/details",
    state: "TURNED_IN",
    due_date: "2026-12-19",
    due_time: "23:59",
    creation_time: "2026-12-12T10:00:00Z",
    max_points: 12,
  },
};

export type MockTask = (typeof TASKS)[keyof typeof TASKS];

const LINKED_EMAIL = "student.e2e@kre.dp.ua";
const GOOGLE_USER_ID = "e2e-google-user";

/** Імітує вже прив'язаний акаунт @kre.dp.ua (без справжнього входу в Google). */
export async function seedLinkedClassroom(page: Page, groupId: number = GROUPS.g85.id) {
  await page.addInitScript(
    ({ gid, email, uid }) => {
      if (sessionStorage.getItem("e2e:classroom-seeded")) return;
      sessionStorage.setItem("e2e:classroom-seeded", "1");
      localStorage.setItem("schedule:classroom_linked_email", email);
      localStorage.setItem("schedule:classroom_google_user_id", uid);
      localStorage.setItem("schedule:classroom_linked_group_id", String(gid));
      localStorage.setItem("schedule:classroom_session_token", "e2e-session-token");
    },
    { gid: groupId, email: LINKED_EMAIL, uid: GOOGLE_USER_ID },
  );
}

type ClassroomMode = { kind: "tasks"; tasks: MockTask[] } | { kind: "error"; status: number };

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Мокає всі виклики /api/classroom/* відповідно до сценарію. */
export async function mockClassroom(page: Page, mode: ClassroomMode, groupId: number = GROUPS.g85.id) {
  const now = new Date("2026-12-23T07:25:00Z").toISOString();
  const submissions = (tasks: MockTask[]) =>
    Object.fromEntries(tasks.map((t) => [t.url, { state: t.state, grade: null, maxPoints: t.max_points }]));

  await page.route("**/api/classroom/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (mode.kind === "error") {
      return json(route, { detail: "Classroom тимчасово недоступний" }, mode.status);
    }
    const tasks = mode.tasks;
    if (path.endsWith(`/groups/${groupId}/status`)) {
      return json(route, {
        connected: true,
        requires_auth: false,
        last_synced_at: now,
        has_client_secret: true,
        connected_accounts_count: 1,
        total_accounts_count: 1,
        tasks,
      });
    }
    if (path.endsWith("/user-submissions") || path.endsWith("/classroom/sync")) {
      return json(route, {
        connected: true,
        group_id: groupId,
        group_name: "85",
        user_email: LINKED_EMAIL,
        google_user_id: GOOGLE_USER_ID,
        session_token: "e2e-session-token",
        last_synced_at: now,
        updated_at: now,
        tasks,
        submissions: submissions(tasks),
        synced_links: 0,
        synced_tasks: tasks.length,
        synced_students: 1,
        synced_teacher_names: [TEACHERS.web],
        client_state: {},
      });
    }
    if (path.endsWith("/client-state")) {
      return json(route, { ok: true, client_state: {} });
    }
    if (path.endsWith("/classroom/status")) {
      return json(route, { has_client_secret: true, client_id: "e2e-client-id" });
    }
    return json(route, {});
  });
}
