import { test, expect, seedHomeGroup } from "../fixtures/test";
import { GROUPS, SUBJECTS, TEACHERS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

test.describe("Основний розклад", () => {
  test("перший візит: вибір групи на вітальному екрані та збереження після перезавантаження", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1, name: "Розклад ДФКР" })).toBeVisible();

    await page.getByRole("button", { name: /Студент/ }).click();
    const search = page.getByRole("searchbox", { name: "Пошук групи" }).or(page.getByRole("combobox", { name: "Пошук групи" }));
    await expect(search).toBeVisible();
    // Список груп підвантажено з API: усі 4 демо-групи доступні.
    const options = page.getByRole("listbox", { name: "Групи" }).getByRole("option");
    await expect(options).toHaveCount(4);

    await search.fill("85");
    await page.getByRole("option", { name: /^85\b/ }).click();

    const onboarding = page.getByRole("dialog", { name: "Швидке налаштування" });
    await expect(onboarding).toBeVisible();
    await onboarding.getByRole("button", { name: "Пропустити" }).click();

    const schedule = new SchedulePage(page);
    await schedule.waitForSchedule();
    await expect(schedule.lessonTitle(SUBJECTS.english)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("schedule:groupId"))).toBe(String(GROUPS.g85.id));

    await page.reload();
    await schedule.waitForSchedule();
    await expect(schedule.pickerTrigger).toContainText("85");
    await expect(schedule.lessonTitle(SUBJECTS.english)).toBeVisible();

    // Повторний візит на корінь відкриває збережену групу, а не вітальний екран.
    await page.goto("/");
    await schedule.waitForSchedule();
    await expect(page.getByRole("heading", { level: 1, name: "Розклад ДФКР" })).toHaveCount(0);
    await expect(schedule.pickerTrigger).toContainText("85");
  });

  test("список груп у пікері та перемикання на іншу групу", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await expect(schedule.lessonTitle(SUBJECTS.english)).toBeVisible();

    await schedule.openPicker();
    await expect(schedule.pickerDialog.getByRole("tab", { name: /Групи \(4\)/ })).toHaveAttribute("aria-selected", "true");
    for (const name of ["75", "85", "86", "92"]) {
      await expect(schedule.pickerDialog.getByRole("button", { name: new RegExp(`^${name}\\b`) }).first()).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(schedule.pickerDialog).toBeHidden();

    await schedule.pickGroup("86");
    await expect(page).toHaveURL(/\/group\/86$/);
    await expect(schedule.lessonTitle(SUBJECTS.philosophy)).toBeVisible();
    await expect(schedule.lessonTitle(SUBJECTS.english)).toHaveCount(0);
    await expect(schedule.pickerTrigger).toContainText("86");
  });

  test("перемикання днів тижня", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");

    await schedule.selectDay("Вт 22");
    await expect(schedule.lessonTitle(SUBJECTS.web)).toBeVisible();
    await expect(schedule.main.getByText(SUBJECTS.pe).first()).toBeVisible();

    await schedule.selectDay("Чт 24");
    await expect(schedule.lessonTitle(SUBJECTS.philosophy)).toBeVisible();
    await expect(schedule.main.getByText(SUBJECTS.pe)).toHaveCount(0);
  });

  test("чисельник/знаменник: пари за типом тижня та повернення на поточний тиждень", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");

    await schedule.selectDay("Пн 21");
    await expect(schedule.weekTypeLabel).toHaveText(/чисельник/i);
    await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toBeVisible();
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toHaveCount(0);

    await schedule.nextWeek();
    await expect(schedule.weekTypeLabel).toHaveText(/знаменник/i);
    await schedule.selectDay("Пн 28");
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
    await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toHaveCount(0);

    await schedule.backToCurrentWeek();
    await expect(schedule.weekTypeLabel).toHaveText(/чисельник/i);
  });

  test("тижневий вигляд: 5 днів і перехід на наступний тиждень", async ({ page }) => {
    const schedule = new SchedulePage(page);
    test.skip(!schedule.isDesktop, "Перемикач «День/Тиждень» є лише від 640px; мобільний шар покрито тестом днів.");
    await schedule.gotoGroup("85");

    await schedule.switchToWeek();
    for (const day of ["понеділок", "вівторок", "середа", "четвер", "пʼятниця"]) {
      await expect(schedule.main.getByRole("button", { name: new RegExp(`^${day}`) })).toBeVisible();
    }
    await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toBeVisible();
    await expect(schedule.lessonTitle(SUBJECTS.philosophy)).toBeVisible();
    await expect(schedule.lessonTitle(SUBJECTS.math)).toBeVisible();

    await schedule.nextWeek();
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
    await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toHaveCount(0);

    await page.getByRole("button", { name: "Перейти на сьогодні" }).click();
    await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toBeVisible();

    // Повернення до денного вигляду показує поточний день (середа).
    await schedule.switchToDay();
    await expect(schedule.lessonTitle(SUBJECTS.english)).toBeVisible();
  });

  test("підгрупи: вибір підгрупи, збереження після перезавантаження та скидання", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    const card = schedule.lessonCard(SUBJECTS.english);
    await expect(card).toContainText(TEACHERS.english1);
    await expect(card).toContainText(TEACHERS.english2);

    await card.getByRole("button", { name: /^1 підгр\. — показати лише цю підгрупу/ }).click();
    await expect(card).toContainText(TEACHERS.english1);
    await expect(card).not.toContainText(TEACHERS.english2);

    await page.reload();
    await schedule.waitForSchedule();
    const reloaded = schedule.lessonCard(SUBJECTS.english);
    await expect(reloaded).not.toContainText(TEACHERS.english2);

    await reloaded.getByRole("button", { name: /^1 підгр\. — ваша підгрупа/ }).click();
    await expect(reloaded).toContainText(TEACHERS.english2);
  });

  test("група з URL має пріоритет над збереженою домашньою групою", async ({ page }) => {
    await seedHomeGroup(page, GROUPS.g85.id);
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("86");
    await expect(schedule.pickerTrigger).toContainText("86");
    await expect(schedule.lessonTitle(SUBJECTS.philosophy)).toBeVisible();
    // Перегляд чужої групи не перезаписує домашню.
    expect(await page.evaluate(() => localStorage.getItem("schedule:groupId"))).toBe(String(GROUPS.g85.id));
  });
});
