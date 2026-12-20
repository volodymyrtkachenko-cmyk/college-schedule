import type { Page, Route } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { NEXT_MONDAY, SUBJECTS } from "../fixtures/data";
import { SchedulePage } from "../pages/SchedulePage";

/** Запити розкладу на наступний тиждень (поточний приходить ще з SSR). */
const isNextWeekRequest = (url: URL) => {
  if (!url.pathname.endsWith("/api/schedule/week")) return false;
  const target = url.searchParams.get("target_date") ?? "";
  return target >= NEXT_MONDAY && target < "2027-01-04";
};

async function routeNextWeek(page: Page, handler: (route: Route) => Promise<void>) {
  await page.route((url) => isNextWeekRequest(url), handler);
}

const ERROR_TEXT = "Не вдалося завантажити розклад.";

test.describe("Стійкість до збоїв мережі", () => {
  test("повільний бекенд («холодний старт»): показується скелетон, потім дані", async ({ page }) => {
    await routeNextWeek(page, async (route) => {
      await new Promise((r) => setTimeout(r, 2_500));
      await route.continue();
    });
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await schedule.nextWeek();

    const skeleton = page.getByRole("status", { name: "Завантаження розкладу" });
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute("aria-busy", "true");
    await expect(skeleton).toBeHidden({ timeout: 15_000 });
    await expect(schedule.lessons.first()).toBeVisible();
  });

  test("HTTP 500: зрозуміле повідомлення і кнопка «Спробувати ще раз»", async ({ page, guard }) => {
    guard.allowHttp("/api/schedule/week");
    let fail = true;
    await routeNextWeek(page, async (route) => {
      if (fail) {
        await route.fulfill({ status: 500, contentType: "application/json", body: '{"detail":"Internal Server Error"}' });
      } else {
        await route.continue();
      }
    });
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await schedule.nextWeek();

    const alert = page.getByRole("alert").filter({ hasText: ERROR_TEXT });
    await expect(alert).toBeVisible();
    const retry = page.getByRole("button", { name: "Спробувати ще раз" });
    await expect(retry).toBeVisible();

    fail = false;
    await retry.click();
    await expect(alert).toBeHidden();
    await schedule.selectDay("Пн 28");
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  });

  test("таймаут запиту: повідомлення про помилку замість нескінченного лоадера", async ({ page, guard }) => {
    guard.allowHttp("/api/schedule/week");
    await routeNextWeek(page, (route) => route.abort("timedout"));
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await schedule.nextWeek();
    await expect(page.getByRole("alert").filter({ hasText: ERROR_TEXT })).toBeVisible();
    await expect(page.getByRole("status", { name: "Завантаження розкладу" })).toHaveCount(0);
  });

  test("немає мережі: помилка, а після відновлення — розклад", async ({ page, context, guard }) => {
    guard.allowHttp("/api/");
    guard.allowConsole(/ERR_INTERNET_DISCONNECTED|Failed to fetch|NetworkError/);
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");

    await context.setOffline(true);
    await schedule.nextWeek();
    const alert = page.getByRole("alert").filter({ hasText: ERROR_TEXT });
    await expect(alert).toBeVisible();

    await context.setOffline(false);
    await page.getByRole("button", { name: "Спробувати ще раз" }).click();
    await expect(alert).toBeHidden();
    await expect(schedule.lessons.first()).toBeVisible();
  });
});

test.describe("Сторінка 404", () => {
  for (const path of ["/nema-takoi-storinky", "/group/nema-takoi-hrupy"]) {
    test(`${path}: українська локалізація і темна тема`, async ({ page, guard }) => {
      guard.allowHttp(path);
      const response = await page.goto(path);
      // /group/[code] має loading.tsx: Next.js починає стрімінг до notFound(), тому статус може бути 200
      // («м'який 404»). Тоді сторінка обовʼязково має noindex, щоб не потрапити в пошук.
      expect([200, 404]).toContain(response?.status());
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      await expect(page).toHaveTitle(/Сторінку не знайдено/);
      await expect(page.locator("html")).toHaveAttribute("lang", "uk");
      await expect(page.getByRole("heading", { level: 1, name: "Такої сторінки немає" })).toBeVisible();

      const nav = page.getByRole("navigation", { name: "Куди перейти" });
      await expect(nav.getByRole("link", { name: "Список груп" })).toHaveAttribute("href", "/groups");
      await expect(nav.getByRole("link", { name: "На головну" })).toHaveAttribute("href", "/");

      // Темна тема: фон сторінки темний, текст світлий (без білих «спалахів»).
      const colors = await page.evaluate(() => {
        const lum = (c: string) => {
          const [r, g, b] = (c.match(/\d+(\.\d+)?/g) || ["255", "255", "255"]).slice(0, 3).map(Number);
          const f = (v: number) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const bg = getComputedStyle(document.body).backgroundColor;
        const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
        const h1 = getComputedStyle(document.querySelector("h1")!).color;
        return { body: lum(bg), html: lum(htmlBg), h1: lum(h1), bgRaw: bg, htmlRaw: htmlBg };
      });
      expect(Math.min(colors.body, colors.html), JSON.stringify(colors)).toBeLessThan(0.05);
      expect(colors.h1).toBeGreaterThan(0.6);

      await nav.getByRole("link", { name: "Список груп" }).click();
      await expect(page).toHaveURL(/\/groups$/);
    });
  }
});
