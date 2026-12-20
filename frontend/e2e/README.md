# E2E-тести (Playwright)

Набір перевіряє публічний розклад як користувач: справжній FastAPI-бекенд на SQLite з демо-даними
та production-збірку Next.js. Збої мережі, «холодний старт» і Google Classroom мокаються через `page.route`,
тому тести не ходять ні в прод-API на Heroku, ні в Google.

## Запуск

```bash
# одноразово: залежності бекенду (з кореня репозиторію) і браузер
python3 -m venv .venv && .venv/bin/pip install -r backend/requirements.txt
cd frontend && npm ci && npx playwright install --with-deps chromium

# увесь набір (збере фронтенд, підніме бекенд на :8010 і сайт на :3100)
npx playwright test

# лише одна ширина / один файл
npx playwright test --project=mobile-390
npx playwright test e2e/specs/schedule.spec.ts

# звіт зі скриншотами й трасами
npx playwright show-report
```

Якщо фронтенд уже зібраний з `NEXT_PUBLIC_API_URL=http://127.0.0.1:8010`, додайте `E2E_SKIP_BUILD=1`.
Інтерпретатор Python для бекенду можна задати через `E2E_PYTHON`.

## Структура

| Шлях | Що там |
| --- | --- |
| `e2e/backend/seed.py` | Детерміновані демо-дані: групи 75/85/86/92, 4 пари на день, чисельник/знаменник, підгрупи, довгі назви |
| `e2e/backend/start.sh` | Ізольований бекенд: SQLite, без cron, без автоімпорту з kre.dp.ua |
| `e2e/fixtures/test.ts` | Фікстури: фіксований час (ср 23.12.2026 09:30, Київ) і «охоронець» консолі/мережі |
| `e2e/fixtures/classroom.ts` | Моки Google Classroom (прив'язаний акаунт, ДЗ, помилки) |
| `e2e/fixtures/layout-audit.ts` | Автоперевірки верстки: горизонтальний скрол, вихід за край, розрив слів, CLS |
| `e2e/pages/SchedulePage.ts` | Page Object розкладу (десктоп і мобільний шар) |
| `e2e/specs/schedule.spec.ts` | Вибір групи, збереження, дні, тижні, чисельник/знаменник, підгрупи |
| `e2e/specs/homework.spec.ts` | ДЗ: без прив'язки, картки, вкладки, деталі, порожній стан, помилка 500 |
| `e2e/specs/resilience.spec.ts` | Повільна відповідь, 500, таймаут, офлайн, сторінки 404 |
| `e2e/specs/a11y.spec.ts` | axe-core (WCAG 2.1 AA), клавіатура, aria-атрибути |
| `e2e/specs/layout.spec.ts` | Візуальний аудит із повними скриншотами на 390/500/768/1024/1440 |

## Проєкти (ширини)

`desktop-1440` і `mobile-390` проганяють усі функціональні сценарії; `laptop-1024`, `tablet-768`
і `mobile-500` — лише візуальний аудит. Кожен тест падає, якщо в консолі є `console.error`,
неперехоплена помилка сторінки або відповідь 4xx/5xx, яку тест явно не дозволив (`guard.allowHttp`).

Фільтра за типом заняття в інтерфейсі немає, тому окремого тесту для нього теж немає.
