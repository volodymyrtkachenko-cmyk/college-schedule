import type { Page } from "@playwright/test";
import { test, expect, seedHomeGroup } from "../fixtures/test";
import { mockClassroom, seedLinkedClassroom, TASKS } from "../fixtures/classroom";
import { SchedulePage } from "../pages/SchedulePage";

/** На смартфоні завдання — окрема вкладка нижньої навігації, на десктопі — бічна панель. */
async function openTasks(page: Page, schedule: SchedulePage) {
  if (!schedule.isDesktop) {
    await page.getByRole("navigation", { name: "Нижня навігація" }).getByRole("link", { name: "Завдання" }).click();
    await expect(page).toHaveURL(/tab=tasks/);
  }
}

test.describe("Домашні завдання (Google Classroom, мережа замокана)", () => {
  // Студент відкриває свою (домашню) групу — лише тоді є вкладка «Завдання» в нижній навігації.
  test.beforeEach(async ({ page }) => {
    await seedHomeGroup(page);
  });

  test("без прив'язки: завдання захищені, приклад завдання відкривається і закривається", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await openTasks(page, schedule);

    const demo = page.getByRole("button", { name: "Переглянути приклад завдання" }).first();
    await expect(demo).toBeVisible();
    if (!schedule.isDesktop) {
      await expect(page.getByRole("heading", { name: "Завдання захищено" })).toBeVisible();
    }
    await demo.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(demo).toBeFocused();
  });

  test("прив'язаний акаунт: картки ДЗ, вкладки статусів і деталі завдання", async ({ page }) => {
    await seedLinkedClassroom(page);
    await mockClassroom(page, { kind: "tasks", tasks: [TASKS.pending, TASKS.overdue, TASKS.done] });
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await openTasks(page, schedule);

    const pending = page.getByText(TASKS.pending.title).first();
    await expect(pending).toBeVisible();

    if (!schedule.isDesktop) {
      const tabs = page.getByRole("tablist", { name: "Категорії завдань" });
      await expect(tabs.getByRole("tab", { name: /До здачі/ })).toHaveAttribute("aria-selected", "true");

      await tabs.getByRole("tab", { name: /Борги/ }).click();
      await expect(page.getByText(TASKS.overdue.title).first()).toBeVisible();

      await tabs.getByRole("tab", { name: /Здано/ }).click();
      await expect(page.getByText(TASKS.done.title).first()).toBeVisible();

      await tabs.getByRole("tab", { name: /До здачі/ }).click();
    }

    await page.getByRole("button", { name: new RegExp(TASKS.pending.title.slice(0, 20)) }).first().click();
    const dialog = page.getByRole("dialog", { name: new RegExp(TASKS.pending.title.slice(0, 20)) });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: /Відкрити в Classroom/ })).toHaveAttribute("href", /classroom\.google\.com/);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("порожній стан: немає активних завдань", async ({ page }) => {
    test.skip(test.info().project.name.startsWith("desktop"), "Порожній стан вкладки перевіряємо в мобільному шарі.");
    await seedLinkedClassroom(page);
    await mockClassroom(page, { kind: "tasks", tasks: [] });
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await openTasks(page, schedule);
    await expect(page.getByText("Нових завдань до здачі немає")).toBeVisible();
  });

  test("помилка Classroom (500) не ламає розклад", async ({ page, guard }) => {
    guard.allowHttp("/api/classroom/");
    await seedLinkedClassroom(page);
    await mockClassroom(page, { kind: "error", status: 500 });
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await expect(schedule.lessons.first()).toBeVisible();
    await openTasks(page, schedule);
    await expect(page.locator("body")).not.toContainText(/Application error|Unhandled Runtime Error/);
  });
});
