import type { Page, TestInfo } from "@playwright/test";
import { test, expect, seedHomeGroup } from "../fixtures/test";
import { auditLayout, CLS_INIT_SCRIPT, type LayoutReport } from "../fixtures/layout-audit";
import { mockClassroom, seedLinkedClassroom, TASKS } from "../fixtures/classroom";
import { SUBJECTS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

/**
 * Візуальний аудит на 390 / 500 / 768 / 1024 / 1440 px.
 * Кожен екран: повний скриншот у звіт + автоматичні перевірки верстки.
 */
async function capture(page: Page, testInfo: TestInfo, name: string, opts: { checkCls?: boolean } = {}) {
  // Даємо завершитися анімаціям появи (≤320 мс за токенами руху).
  await page.waitForTimeout(700);
  const report: LayoutReport = await auditLayout(page);
  const file = testInfo.outputPath(`${testInfo.project.name}--${name}.png`);
  const textBefore = await page.evaluate(() => document.body.innerText.length);
  await page.screenshot({ path: file, fullPage: true, animations: "disabled" });
  // CI: артефакти Actions не завжди можна завантажити, тому за потреби дублюємо стислий JPEG у лог.
  if (process.env.E2E_LOG_SCREENSHOTS === "1") {
    const jpeg = await page.screenshot({ fullPage: true, type: "jpeg", quality: 60, scale: "css", animations: "disabled" });
    console.log(`[shot:${testInfo.project.name}--${name}]${jpeg.toString("base64")}[/shot]`);
  }
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({
    text: document.body.innerText.length,
    w: window.innerWidth,
    h: window.innerHeight,
    resizes: (window as unknown as { __e2eResizes?: string[] }).__e2eResizes ?? [],
  }));
  console.log(`[shot-state] ${testInfo.project.name} ${name} textBefore=${textBefore} after=${JSON.stringify(after)}`);
  await testInfo.attach(`${name}.png`, { path: file, contentType: "image/png" });
  await testInfo.attach(`${name}.layout.json`, { body: JSON.stringify(report, null, 2), contentType: "application/json" });
  console.log(`[layout] ${testInfo.project.name} ${name} ${JSON.stringify(report)}`);

  expect.soft(report.pageOverflowX, `${name}: горизонтальний скрол сторінки`).toBe(0);
  expect.soft(report.offenders, `${name}: елементи за межами екрана`).toEqual([]);
  expect.soft(report.brokenWords, `${name}: слова розірвано посередині`).toEqual([]);
  if (opts.checkCls) expect.soft(report.cls, `${name}: зсув макета (CLS)`).toBeLessThan(0.1);
  return report;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(CLS_INIT_SCRIPT);
  await page.addInitScript(() => {
    const log: string[] = [];
    (window as unknown as { __e2eResizes: string[] }).__e2eResizes = log;
    window.addEventListener("resize", () => log.push(`${window.innerWidth}x${window.innerHeight}`));
  });
});

test("денний розклад (середа з підгрупами)", async ({ page }, testInfo) => {
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  await expect(schedule.lessonTitle(SUBJECTS.english)).toBeVisible();
  await capture(page, testInfo, "01-day", { checkCls: true });

  await schedule.selectDay("Чт 24");
  await expect(schedule.lessonTitle(SUBJECTS.philosophy)).toBeVisible();
  await capture(page, testInfo, "02-day-long-subject");
});

test("тижневий вигляд", async ({ page }, testInfo) => {
  const width = page.viewportSize()!.width;
  test.skip(width < 640, "Тижнева сітка доступна від 640px.");
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  if (schedule.isDesktop) {
    await schedule.switchToWeek();
  } else {
    await page.getByRole("banner").getByRole("button", { name: "Тиждень", exact: true }).click();
  }
  // Пустий кадр між «День» → «Тиждень» не допускається: одразу скелетон або сітка.
  await expect(page.locator(".desktop-week-grid, [data-week-skeleton], .snap-x").first()).toBeVisible({ timeout: 1_500 });
  await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toBeVisible();
  await capture(page, testInfo, "03-week");

  if (schedule.isDesktop) {
    // Права межа сітки збігається з правою межею рядка заголовка тижня (кнопка «Дії з розкладом»).
    const grid = await page.locator(".desktop-week-grid").boundingBox();
    const actions = await page.getByRole("button", { name: "Дії з розкладом" }).boundingBox();
    expect(grid && actions).toBeTruthy();
    console.log(`[layout] ${testInfo.project.name} week-align grid=${JSON.stringify(grid)} actions=${JSON.stringify(actions)}`);
    expect.soft(Math.abs(grid!.x + grid!.width - (actions!.x + actions!.width)), "вирівнювання сітки тижня").toBeLessThanOrEqual(2);
  }

  // Назви днів у заголовках колонок не обрізаються («Сер…» на 1024px).
  const clippedDays = await page.locator("[data-morph-day]").evaluateAll((els) =>
    els.filter((e) => e.getBoundingClientRect().width > 0 && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
  );
  expect.soft(clippedDays, "обрізані назви днів у сітці тижня").toEqual([]);

  await schedule.nextWeek();
  await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  await capture(page, testInfo, "04-week-next");
});

test("пікер груп", async ({ page }, testInfo) => {
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  await capture(page, testInfo, "05-before-picker");
  await schedule.openPicker();
  await capture(page, testInfo, "06-picker-open");
  await schedule.pickerDialog.getByRole("tab", { name: /Викладачі/ }).click();
  await capture(page, testInfo, "07-picker-teachers");
});

test("завдання Classroom (замокано)", async ({ page }, testInfo) => {
  await seedHomeGroup(page);
  await seedLinkedClassroom(page);
  await mockClassroom(page, { kind: "tasks", tasks: [TASKS.pending, TASKS.overdue, TASKS.done] });
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  if (!schedule.isDesktop) {
    await page.getByRole("navigation", { name: "Нижня навігація" }).getByRole("link", { name: "Завдання" }).click();
  }
  await expect(page.getByText(TASKS.pending.title).first()).toBeVisible();
  await capture(page, testInfo, "08-tasks");
});

test("сторінка 404", async ({ page, guard }, testInfo) => {
  guard.allowHttp("/nema-takoi-storinky");
  await page.goto("/nema-takoi-storinky");
  await expect(page.getByRole("heading", { level: 1, name: "Такої сторінки немає" })).toBeVisible();
  await capture(page, testInfo, "09-404", { checkCls: true });
});

test("розклад дзвінків і налаштування", async ({ page }, testInfo) => {
  await page.goto("/bells");
  await expect(page.getByText("09:00").first()).toBeVisible();
  await capture(page, testInfo, "10-bells");
  await page.goto("/settings?mode=student");
  await expect(page.locator("main")).toBeVisible();
  await capture(page, testInfo, "11-settings");
});

test("зміна розміру вікна (поворот планшета, звуження вікна) не ламає розклад", async ({ page }, testInfo) => {
  const original = page.viewportSize()!;
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  if (original.width >= 1024) {
    await schedule.switchToWeek();
    await schedule.nextWeek();
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  }

  const visibleText = () => page.evaluate(() => document.body.innerText.trim().length);
  const before = await visibleText();
  // Ланцюжок, що трапляється в житті: вузьке вікно → планшет → назад до початкового розміру.
  for (const size of [{ width: 375, height: 800 }, { width: 800, height: 1024 }, original]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    const text = await visibleText();
    console.log(`[resize] ${testInfo.project.name} ${size.width}x${size.height} text=${text} before=${before}`);
    await expect(page.locator("main").getByRole("heading", { level: 3 }).first(), `розклад видно на ${size.width}px`).toBeVisible();
  }
  expect(await visibleText(), "після повернення розміру сторінка не порожня").toBeGreaterThan(before * 0.5);
});
