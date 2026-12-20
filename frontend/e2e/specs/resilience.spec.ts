import type { Page, Route } from "@playwright/test";
import { test, expect } from "../fixtures/test";
import { GROUPS, NEXT_MONDAY, SUBJECTS } from "../fixtures/data";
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
const ESTIMATED_TEXT = /Орієнтовний розклад з іншого тижня/;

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
    await expect(schedule.weekTypeLabel).toHaveText(/знаменник/i);
  });

  test("HTTP 500 на іншому тижні: орієнтовний розклад з кешу і кнопка «Оновити»", async ({ page, guard }) => {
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

    // Користувач не лишається з порожнім екраном: показано останній відомий тиждень із попередженням.
    const banner = page.getByRole("status").filter({ hasText: ESTIMATED_TEXT });
    await expect(banner).toBeVisible();
    await expect(schedule.lessons.first()).toBeVisible();

    fail = false;
    await banner.getByRole("button", { name: "Оновити" }).click();
    await expect(banner).toBeHidden();
    await schedule.selectDay("Пн 28");
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
  });

  test("HTTP 500 без кешу: картка помилки з «Спробувати ще раз»", async ({ page, guard }) => {
    guard.allowHttp("/api/schedule/week");
    let fail = true;
    await page.route(
      (url) => url.pathname.endsWith("/api/schedule/week") && url.searchParams.get("group_id") === String(GROUPS.g86.id),
      async (route) => {
        if (fail) await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
        else await route.continue();
      },
    );
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await schedule.pickGroup("86");

    const alert = page.getByRole("alert").filter({ hasText: ERROR_TEXT });
    await expect(alert).toBeVisible();
    fail = false;
    await page.getByRole("button", { name: "Спробувати ще раз" }).click();
    await expect(alert).toBeHidden();
    await expect(schedule.lessons.first()).toBeVisible();
  });

  test("таймаут запиту: без нескінченного лоадера", async ({ page, guard }) => {
    guard.allowHttp("/api/schedule/week");
    await routeNextWeek(page, (route) => route.abort("timedout"));
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");
    await schedule.nextWeek();
    await expect(page.getByRole("status").filter({ hasText: ESTIMATED_TEXT })).toBeVisible();
    await expect(page.getByRole("status", { name: "Завантаження розкладу" })).toHaveCount(0);
  });

  test("немає мережі: попередження, а після відновлення — актуальний тиждень", async ({ page, context, guard }) => {
    guard.allowHttp("/api/");
    guard.allowConsole(/ERR_INTERNET_DISCONNECTED|Failed to fetch|NetworkError/);
    const schedule = new SchedulePage(page);
    await schedule.gotoGroup("85");

    await context.setOffline(true);
    await schedule.nextWeek();
    const banner = page.getByRole("status").filter({ hasText: ESTIMATED_TEXT });
    await expect(banner).toBeVisible();

    await context.setOffline(false);
    // Застосунок слухає подію online і сам оновлює тиждень; кнопка «Оновити» — запасний шлях.
    await expect(banner).toBeHidden({ timeout: 15_000 });
    await schedule.selectDay("Пн 28");
    await expect(schedule.lessonTitle(SUBJECTS.denominatorOnly)).toBeVisible();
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
      const robots = await page.locator('meta[name="robots"]').evaluateAll((els) => els.map((e) => e.getAttribute("content") || ""));
      expect(robots.length).toBeGreaterThan(0);
      for (const content of robots) expect(content).toContain("noindex");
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
