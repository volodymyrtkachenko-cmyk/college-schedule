import { test, expect } from "../fixtures/test";
import { SUBJECTS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

/**
 * Регресія: на 1024/1440 після переходу на наступний тиждень повний знімок екрана
 * (Playwright на мить змінює розмір в'юпорту) робив сторінку порожньою. Причина — useViewportTier
 * пропускав останню зміну ширини, лишався в «mobile» на широкому екрані: мобільний блок прихований
 * CSS-ом, десктопний не змонтований. Те саме могло статися при швидкій зміні розміру вікна.
 */
test("сторінка не порожніє після швидкої зміни розміру в'юпорту", async ({ page }, testInfo) => {
  test.skip(page.viewportSize()!.width < 1024, "Сценарій десктопний.");
  // ТИМЧАСОВО: хронологія подій навколо знімка.
  await page.addInitScript(() => {
    const log: string[] = [];
    (window as unknown as { __tl: string[] }).__tl = log;
    const t0 = performance.now();
    const stamp = (m: string) => log.push(`${Math.round(performance.now() - t0)} ${m} w=${innerWidth}x${innerHeight} d=${matchMedia("(min-width: 1024px)").matches} h3=${document.querySelectorAll("h3").length} tier=${document.querySelector("main")?.getAttribute("data-viewport-tier")}`);
    addEventListener("resize", () => stamp("resize"));
    matchMedia("(min-width: 1024px)").addEventListener("change", (e) => stamp(`mql-desktop ${e.matches}`));
    matchMedia("(max-width: 639px)").addEventListener("change", (e) => stamp(`mql-mobile ${e.matches}`));
    document.addEventListener("visibilitychange", () => stamp(`visibility ${document.visibilityState}`));
    addEventListener("DOMContentLoaded", () => {
      let last = -1;
      new MutationObserver(() => {
        const n = document.querySelectorAll("h3").length;
        if (n !== last) { last = n; stamp("h3-change"); }
      }).observe(document.body, { childList: true, subtree: true });
      new MutationObserver(() => stamp("tier-attr")).observe(document.body, { attributes: true, subtree: true, attributeFilter: ["data-viewport-tier"] });
    });
  });
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  await schedule.switchToWeek();
  await schedule.nextWeek();
  await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  await page.waitForTimeout(700);
  const textLength = () => page.evaluate(() => document.body.innerText.length);
  const before = await textLength();

  await page.evaluate(() => (window as unknown as { __tl: string[] }).__tl.push("---- screenshot start"));
  await page.screenshot({ path: testInfo.outputPath("full.png"), fullPage: true });
  await page.evaluate(() => (window as unknown as { __tl: string[] }).__tl.push("---- screenshot end"));
  await page.waitForTimeout(500);
  const after = await textLength();
  console.log(`[viewport-regression] ${testInfo.project.name} before=${before} after=${after}`);
  const tl = await page.evaluate(() => (window as unknown as { __tl: string[] }).__tl.slice(-40));
  console.log(`[viewport-tl] ${testInfo.project.name}\n${tl.join("\n")}`);
  expect(after, "текст розкладу лишається на сторінці").toBeGreaterThan(before * 0.8);
  await expect(page.locator(".desktop-week-grid")).toBeVisible();
});
