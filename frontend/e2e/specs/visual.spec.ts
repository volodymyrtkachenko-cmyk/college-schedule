import { test, expect } from "../fixtures/test";
import { SUBJECTS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

/**
 * Регресія: на 1024/1440 після переходу на наступний тиждень повний знімок екрана
 * (Playwright на мить змінює розмір в'юпорту) робив сторінку порожньою. Причина — useViewportTier
 * пропускав останню зміну ширини, лишався в «mobile» на широкому екрані: мобільний блок прихований
 * CSS-ом, десктопний не змонтований. Те саме могло статися при швидкій зміні розміру вікна
 * (звуження до телефонної ширини й назад між двома кадрами).
 */
test("сторінка не порожніє після швидкої зміни розміру в'юпорту", async ({ page }, testInfo) => {
  test.skip(page.viewportSize()!.width < 1024, "Сценарій десктопний.");
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  await schedule.switchToWeek();
  await schedule.nextWeek();
  await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  await page.waitForTimeout(700);
  const textLength = () => page.evaluate(() => document.body.innerText.length);
  const before = await textLength();

  await page.screenshot({ path: testInfo.outputPath("full.png"), fullPage: true });
  await page.waitForTimeout(500);
  const after = await textLength();
  console.log(`[viewport-regression] ${testInfo.project.name} before=${before} after=${after}`);
  expect(after, "текст розкладу лишається на сторінці").toBeGreaterThan(before * 0.8);
  await expect(page.locator(".desktop-week-grid")).toBeVisible();
});
