// ТИМЧАСОВА діагностика: чому сторінка стає порожньою після знімка екрана на наступному тижні.
import { test, expect } from "../fixtures/test";
import { SUBJECTS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

test("diag: порожня сторінка після знімка", async ({ page }, testInfo) => {
  test.skip(page.viewportSize()!.width < 1024);
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  await schedule.switchToWeek();
  await schedule.nextWeek();
  await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  await page.waitForTimeout(700);
  const dump = (label: string) =>
    page.evaluate((label) => {
      const anims = document.getAnimations().map((a) => {
        const eff = a.effect as KeyframeEffect | null;
        const t = eff?.target as Element | null;
        return `${(a as CSSAnimation).animationName ?? a.constructor.name}|${a.playState}|${eff?.pseudoElement ?? ""}|${t ? t.tagName + "." + String(t.className).slice(0, 60) : ""}`;
      });
      const h = page_heading();
      function page_heading() {
        const el = document.querySelector("main h3");
        const chain: string[] = [];
        for (let n: Element | null = el; n; n = n.parentElement) {
          const cs = getComputedStyle(n);
          if (cs.display === "none" || cs.visibility !== "visible" || cs.opacity !== "1" || cs.contentVisibility !== "visible")
            chain.push(`${n.tagName}.${String(n.className).slice(0, 80)} d=${cs.display} v=${cs.visibility} o=${cs.opacity} cv=${cs.contentVisibility}`);
        }
        return { found: Boolean(el), chain };
      }
      return {
        label,
        text: document.body.innerText.slice(0, 200),
        len: document.body.innerText.length,
        html: { ...document.documentElement.dataset, cls: document.documentElement.className },
        anims,
        h,
        mainCount: document.querySelectorAll("main").length,
        h3: document.querySelectorAll("h3").length,
      };
    }, label);
  console.log("[diag-blank]", JSON.stringify(await dump("before")));
  await page.screenshot({ path: testInfo.outputPath("a.png"), fullPage: true, animations: "disabled" });
  console.log("[diag-blank]", JSON.stringify(await dump("after-disabled")));
  await page.waitForTimeout(500);
  console.log("[diag-blank]", JSON.stringify(await dump("after-500ms")));
});

test("diag: знімок без вимкнення анімацій", async ({ page }, testInfo) => {
  test.skip(page.viewportSize()!.width < 1024);
  const schedule = new SchedulePage(page);
  await schedule.gotoGroup("85");
  await schedule.switchToWeek();
  await schedule.nextWeek();
  await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  await page.waitForTimeout(700);
  await page.screenshot({ path: testInfo.outputPath("b.png"), fullPage: true });
  await page.waitForTimeout(300);
  console.log("[diag-blank] allow-animations len=", await page.evaluate(() => document.body.innerText.length));
});
