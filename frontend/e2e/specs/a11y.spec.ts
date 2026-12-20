import AxeBuilder from "@axe-core/playwright";
import type { Page, TestInfo } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { SUBJECTS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

async function expectNoAxeViolations(page: Page, testInfo: TestInfo, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    // Декоративний фон-підкладка рендериться під контентом і дає хибні спрацювання контрасту.
    .exclude("[aria-hidden='true']")
    .analyze();
  const summary = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(" ")} :: ${n.failureSummary?.split("\n").slice(0, 3).join(" | ")}`),
  }));
  for (const v of results.violations) {
    for (const n of v.nodes.slice(0, 8)) console.log(`[axe] ${testInfo.project.name} ${label} ${v.id} ${n.html.slice(0, 220)}`);
  }
  await testInfo.attach(`axe-${label}.json`, { body: JSON.stringify(summary, null, 2), contentType: "application/json" });
  expect(summary, `Порушення WCAG (${label})`).toEqual([]);
}

test.describe("Доступність", () => {
  test("axe: денний розклад, пікер груп і 404 без порушень WCAG 2.1 AA", async ({ page, guard }, testInfo) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await expectNoAxeViolations(page, testInfo, "day");

    await schedule.openPicker();
    await expectNoAxeViolations(page, testInfo, "picker");
    await page.keyboard.press("Escape");

    guard.allowHttp("/nema-takoi-storinky");
    await page.goto("/nema-takoi-storinky");
    await expectNoAxeViolations(page, testInfo, "404");
  });

  test("axe: тижневий вигляд", async ({ page }, testInfo) => {
    const schedule = new SchedulePage(page);
    test.skip(!schedule.isDesktop, "Тижнева сітка — десктопний вигляд.");
    await schedule.gotoGroup("85");
    await schedule.switchToWeek();
    await expect(schedule.lessonTitle(SUBJECTS.numeratorOnly)).toBeVisible();
    await expectNoAxeViolations(page, testInfo, "week");
  });

  test("клавіатура: skip-link переводить фокус на розклад", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Перейти до розкладу" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
  });

  test("клавіатура: пікер відкривається Enter, закривається Escape і повертає фокус", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");

    await schedule.pickerTrigger.focus();
    await page.keyboard.press("Enter");
    await expect(schedule.pickerDialog).toBeVisible();
    // Фокус переходить усередину діалогу (focus trap).
    await expect.poll(() => schedule.pickerDialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press("Tab");
      expect(await schedule.pickerDialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(schedule.pickerDialog).toBeHidden();
    await expect(schedule.pickerTrigger).toBeFocused();
  });

  test("клавіатура: вибір групи з пошуку стрілками та Enter", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await schedule.openPicker();
    const search = schedule.pickerDialog.getByRole("searchbox", { name: "Пошук групи" });
    await search.focus();
    await page.keyboard.type("86");
    await page.keyboard.press("Enter");
    await expect(schedule.pickerDialog).toBeHidden();
    await expect(page).toHaveURL(/\/group\/86$/);
  });

  test("aria: ключові кнопки мають доступні імена й стани", async ({ page }) => {
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");

    await expect(schedule.pickerTrigger).toHaveAttribute("aria-haspopup", /dialog|true/);

    if (schedule.isDesktop) {
      await expect(schedule.viewToggle.getByRole("button", { name: "День", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(schedule.viewToggle.getByRole("button", { name: "Тиждень", exact: true })).toHaveAttribute("aria-pressed", "false");
    } else {
      await expect(page.getByRole("tablist", { name: "Дні тижня" }).getByRole("tab")).toHaveCount(5);
      await expect(page.locator('[role=tablist][aria-label="Дні тижня"] [role=tab][aria-selected="true"]')).toHaveCount(1);
    }

    // Жодна кнопка у видимій частині застосунку не залишилася без доступного імені.
    const unnamed = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("button, [role=button], a[href]"))
        .filter((el) => el.offsetParent !== null || el.getClientRects().length > 0)
        .filter((el) => {
          const name = (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").trim();
          const labelledBy = el.getAttribute("aria-labelledby");
          return !name && !labelledBy;
        })
        .map((el) => el.outerHTML.slice(0, 160)),
    );
    expect(unnamed).toEqual([]);

    await schedule.openPicker();
    // Нативний <dialog>, відкритий через showModal(), модальний сам по собі (:modal); інакше потрібен aria-modal.
    expect(
      await schedule.pickerDialog.evaluate((d) => d.matches(":modal") || d.getAttribute("aria-modal") === "true"),
    ).toBe(true);
  });
});
