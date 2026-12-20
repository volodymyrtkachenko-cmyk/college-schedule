# Гайд розробника: запуск, тести, деплой, довідники

> Стан гілки `main` на 20 грудня 2026 року. Команди перевірено за конфігураціями репозиторію (`backend/requirements.txt`, `frontend/package.json`, `.github/workflows/ci.yml`, `docker-compose*.yml`, `backend/Procfile`).

## Зміст

1. [Вимоги](#1-вимоги)
2. [Локальний запуск без Docker](#2-локальний-запуск-без-docker)
3. [Локальний запуск через Docker Compose](#3-локальний-запуск-через-docker-compose)
4. [Змінні середовища](#4-змінні-середовища)
5. [Міграції бази даних](#5-міграції-бази-даних)
6. [Тестування](#6-тестування)
7. [CI](#7-ci)
8. [Деплой бекенду на Heroku](#8-деплой-бекенду-на-heroku)
9. [Деплой фронтенду на Vercel](#9-деплой-фронтенду-на-vercel)
10. [Додавання груп і викладачів](#10-додавання-груп-і-викладачів)
11. [Типові проблеми](#11-типові-проблеми)

---

## 1. Вимоги

| Інструмент | Версія | Звідки відомо |
|---|---|---|
| Python | 3.12 | `.python-version`, `backend/runtime.txt` (`python-3.12.8`) |
| Node.js | 20 (CI), Vercel збирає на 24.x | `ci.yml`, налаштування проєкту Vercel |
| PostgreSQL | 16 локально (`docker-compose.yml`), 18 у CI | — |
| Docker | необов'язково | для варіанта з Compose |

## 2. Локальний запуск без Docker

### 2.1 Клонування і змінні

```bash
git clone https://github.com/volodymyrtkachenko-cmyk/college-schedule.git
cd college-schedule
cp .env.example .env
```

У `.env` заповніть щонайменше `DATABASE_URL` і `ADMIN_PASSWORD`. Бекенд читає `.env` з каталогу `backend/` або з кореня (`env_file=(".env", "../.env")`).

### 2.2 База даних

Найпростіше підняти лише PostgreSQL з `docker-compose.yml`:

```bash
docker compose up -d db
```

Типовий `DATABASE_URL` для неї вже є в `.env.example`:

```text
postgresql+psycopg://college_schedule:college_schedule_dev@localhost:5432/college_schedule
```

### 2.3 Бекенд

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt

(cd backend && alembic upgrade head)

./.venv/bin/uvicorn app.main:app --reload --port 8000 --app-dir backend
```

Перевірка: `curl http://localhost:8000/api/health` повертає `{"status":"ok"}`. Swagger доступний на `http://localhost:8000/docs`, бо в розробці `ENVIRONMENT=development`.

Що відбувається під час першого старту (`lifespan` у `main.py`):

1. Якщо користувача `admin` немає, він створюється з паролем `ADMIN_PASSWORD`. Без цієї змінної в розробці генерується тимчасовий пароль і пишеться в лог одним рядком `Generated temporary admin password…`. У продакшні без `ADMIN_PASSWORD` адміністратор не створюється.
2. Якщо таблиця `schedule` порожня, автоматично застосовується знімок `backend/scripts/data/schedule_2026_09_21.json`.
3. З `RUN_CRON=true` стартують фонові цикли: імпорт з `kre.dp.ua`, синхронізація Classroom, Web Push. Для локальної роботи без мережевих запитів задайте `RUN_CRON=false`.

### 2.4 Фронтенд

```bash
cd frontend
npm ci
npm run dev
```

Застосунок відкривається на `http://localhost:3000`. У режимі розробки API за замовчуванням — `http://localhost:8000` (`lib/site.ts`). Service Worker у `npm run dev` вимкнено, тому PWA і push перевіряйте на збірці:

```bash
npm run build && npm run start
```

## 3. Локальний запуск через Docker Compose

```bash
docker compose up --build
```

Піднімаються три сервіси: `db` (PostgreSQL 16), `backend` (порт 8000) і `frontend` (порт 3000). Контейнер бекенду не запускає міграції сам: entrypoint виконує їх лише з аргументом `release`. Після першого старту застосуйте міграції:

```bash
docker compose run --rm backend ./entrypoint.sh release
```

Для розробки з гарячим перезавантаженням додайте оверлей:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

## 4. Змінні середовища

Повний шаблон — `.env.example`. Найважливіші:

### Бекенд

| Змінна | Обов'язкова в продакшні | Зміст |
|---|---|---|
| `DATABASE_URL` | так | `postgresql+psycopg://…`. Для бекапу потрібне пряме підключення, не пулер |
| `ENVIRONMENT` | так | `production` вмикає перевірки секретів, безпечні cookie, ховає Swagger. На Heroku продакшн визначається ще й за змінною `DYNO` |
| `JWT_SECRET_KEY` | так | Застосунок не стартує з типовим значенням |
| `ADMIN_PASSWORD` | так | Пароль першого адміністратора. `admin123` у продакшні заборонено |
| `ACCESS_TOKEN_EXPIRE_MINUTES`, `REFRESH_TOKEN_EXPIRE_DAYS` | ні | Типово 43200 хв (30 днів) і 60 днів |
| `BACKEND_CORS_ORIGINS` | ні | Список через кому. Основний домен додається завжди |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | для Classroom | OAuth-клієнт Google |
| `CLASSROOM_FERNET_KEY`, `CLASSROOM_FERNET_OLD_KEYS` | для Classroom | Ключ шифрування refresh-токенів і старі ключі для ротації |
| `ENCRYPTION_KEY` | для push | Постійний ключ шифрування підписок. Не змінюйте його на живій базі |
| `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | для push | Без них підписка вимкнена |
| `RUN_CRON` | ні | `true` — фонові цикли у вебпроцесі |
| `AUTO_IMPORT_ENABLED`, `AUTO_IMPORT_INTERVAL_MINUTES` | ні | Автоімпорт, типово кожні 30 хв |
| `CLASSROOM_SYNC_INTERVAL_MINUTES` | ні | Базовий денний інтервал синхронізації, типово 10 |
| `IMPORT_CRON_SECRET` | ні | Ключ для `POST /api/admin/import/cron` |
| `TEACHER_PIN` | ні | Початковий PIN викладача. Адміністратор може змінити його в адмінці |
| `SOLVER_USE_SUBPROCESS` | ні | `true` — солвер в окремому процесі (див. [CP-SAT.md](CP-SAT.md#10-ресурси-та-продуктивність)) |
| `ENABLE_DOCS` | ні | `true` вмикає Swagger у продакшні |
| `FORWARDED_ALLOW_IPS` | ні | Довірені проксі для визначення IP у лімітах |

### Фронтенд

| Змінна | Зміст |
|---|---|
| `NEXT_PUBLIC_API_URL` | Адреса бекенду. Вбудовується під час збірки, тому після зміни потрібен новий деплой |
| `NEXT_PUBLIC_SITE_URL` | Канонічна адреса сайту для SEO і карти сайту |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | OAuth-клієнт для входу в Classroom |
| `NEXT_PUBLIC_DEFAULT_GROUP_ID`, `NEXT_PUBLIC_DEFAULT_GROUP_NAME` | Група за замовчуванням для нового відвідувача |

Не комітьте `.env`, ключі, дампи бази. `.gitignore` уже їх виключає.

## 5. Міграції бази даних

Схемою керує лише Alembic (`backend/alembic/versions/`, 67 міграцій). Створення таблиць через `create_all` дозволено тільки для тестової бази в пам'яті (`RUN_SCHEMA_BOOTSTRAP=true`).

```bash
cd backend
alembic revision -m "add something"   # нова міграція
alembic upgrade head                  # застосувати
alembic downgrade -1                  # відкотити останню
alembic current                       # поточна ревізія
```

На Heroku міграції запускає процес `release` перед кожним релізом.

## 6. Тестування

Ті самі перевірки, що й у CI:

```bash
# Бекенд: SQLite у пам'яті, без зовнішніх сервісів
cd backend
DATABASE_URL='sqlite+aiosqlite:///:memory:' RUN_CRON=false ../.venv/bin/pytest -q

# Інтеграційні тести з PostgreSQL (окрема тестова база!)
TEST_POSTGRES_URL='postgresql+psycopg://user:pass@localhost:5432/college_schedule_test' \
  DATABASE_URL='sqlite+aiosqlite:///:memory:' RUN_CRON=false ../.venv/bin/pytest -q

# Перевірка бекапу на вигаданих даних
python backend/scripts/db_backup.py --self-test

# Фронтенд
cd frontend
npm run typecheck          # tsc --noEmit, strict
npm test                   # node --test tests/*.cjs
npm run check:contrast     # WCAG AA для всіх тем і акцентів
npm run build              # продакшн-збірка
npm run check:seo          # карта сайту, robots, канонічні адреси в збірці
```

Результати на коміті `60a4956` (прогін CI 20 грудня 2026 року):

| Набір | Результат |
|---|---|
| Бекенд, `pytest` з PostgreSQL | 430 passed, 3 skipped за 73,6 с |
| Фронтенд, `node --test` | 202 тести, 0 падінь |
| Контраст WCAG AA | 292 / 292 пари, 12 комбінацій «тема × акцент» |

Три пропущені тести — бенчмарк солвера масштабу коледжу. Вмикаються так:

```bash
RUN_SOLVER_BENCH=1 ../.venv/bin/pytest tests/test_solver_stress.py -q -s
```

Без `TEST_POSTGRES_URL` локально пропускається більше тестів: це очікувано, бо частина перевіряє специфіку PostgreSQL (блокування, послідовності, міграції).

## 7. CI

`.github/workflows/ci.yml` запускається на push і pull request у `main`, якщо змінилися `backend/` або `frontend/`:

1. **verify:** PostgreSQL 18 як сервіс, `pip install`, `pytest -q`, самоперевірка бекапу, `npm ci`, `typecheck`, `test`, `check:contrast`.
2. **deploy-heroku:** лише після успішного `verify` і лише на push у `main`. Пушить код у Git-репозиторій Heroku і ловить невдалий release-етап.
3. **Перевірка доступності:** після деплою `check-deployment.py` відкриває публічний сайт, API, календар і push.

Окремо `availability.yml` повторює ту саму перевірку кожні дві години. `python-app.yml` — ручні операції з Heroku (масштабування воркера, логи), `heroku-web-push.yml` — одноразове налаштування VAPID.

Зміни лише в `docs/` CI не запускають.

## 8. Деплой бекенду на Heroku

### 8.1 Автоматичний шлях

Злиття в `main` із зеленим `verify` запускає `deploy-heroku`. Секрети репозиторію GitHub: `HEROKU_API_KEY` і `HEROKU_APP_NAME`. Без них крок деплою пропускається з повідомленням.

### 8.2 Перше налаштування застосунку

1. Створіть застосунок і підключіть Python buildpack. `Procfile`, `runtime.txt` і `requirements.txt` лежать у `backend/`, тому застосунок має збирати саме цей підкаталог (наприклад, monorepo-buildpack зі змінною `APP_BASE=backend`). Перевірте цей пункт у налаштуваннях наявного застосунку: у репозиторії ця конфігурація не зберігається.
2. Задайте змінні з розділу 4 (`heroku config:set …`). Обов'язково: `DATABASE_URL` (Neon), `JWT_SECRET_KEY`, `ADMIN_PASSWORD`, `ENVIRONMENT=production`.
3. Процеси з `backend/Procfile`:

   | Процес | Що робить |
   |---|---|
   | `release` | `alembic upgrade head` |
   | `web` | `uvicorn app.main:app` на `$PORT`, з `--proxy-headers` |
   | `worker` | `python -m app.worker` — фонові цикли окремо від вебпроцесу |

4. Фонові цикли працюють або у `web` (`RUN_CRON=true`, типово), або у `worker` (тоді `RUN_CRON=false` у `web`). Не вмикайте обидва одночасно, інакше імпорт і синхронізація подвояться.

### 8.3 Ручний деплой

```bash
heroku git:remote -a <heroku-app>
git push heroku main
heroku logs --tail -a <heroku-app>
```

### 8.4 Після деплою

```bash
curl https://<heroku-app>.herokuapp.com/api/health
```

Відповідь `{"status":"ok"}` і зелений крок «Verify public site…» у CI означають, що реліз живий. Якщо release-етап упав, Heroku лишає попередню версію, а CI позначає крок як невдалий з повідомленням `Heroku rejected the release`.

## 9. Деплой фронтенду на Vercel

1. Проєкт Vercel `college-schedule`, фреймворк Next.js. Корінь збірки — каталог `frontend/` (у корені репозиторію немає `package.json`).
2. Змінні середовища з розділу 4, передусім `NEXT_PUBLIC_API_URL` і `NEXT_PUBLIC_SITE_URL`. Вони вбудовуються під час збірки.
3. Деплой продакшну відбувається автоматично після злиття в `main`. Кожна гілка та pull request отримують preview-деплой.
4. Домени: `rozklad-dfkr.pp.ua` і `www.rozklad-dfkr.pp.ua`. Запити на `*.vercel.app` редиректяться на основний домен (`next.config.mjs`). Preview-адреси закриті Vercel SSO, публічні лише власні домени.
5. Бекенд має дозволити домен фронтенду в CORS. Основний домен дозволено завжди, інші додавайте в `BACKEND_CORS_ORIGINS`.

Перевірка після деплою: відкрийте сторінку групи, сторінку `/bells` і `/sitemap.xml`. Для SEO-перевірки опублікованих сторінок є `npm run check:seo -- --live`.

## 10. Додавання груп і викладачів

### 10.1 Через адмінку (основний шлях)

Ролі `admin` або `editor`.

1. **Викладач.** `/admin?resource=teachers` → «Додати». Коротке ім'я (`name`, як на сайті коледжу), повне ім'я, кабінет. Електронну пошту вказуйте лише робочу.
2. **Група.** `/admin?resource=groups` → «Додати». Назва, відділення, рік вступу (з нього рахується курс), куратор.
3. **Навантаження.** `/admin?resource=curriculum`: для кожного предмета групи — викладач, кількість пар за 2 тижні, потік, закріплення. Обов'язково один рядок «Виховна година» з куратором групи: без нього `precheck` не дасть запустити генератор.
4. **Обмеження викладача.** `/admin?resource=constraints`: жорсткі (заборона) або м'які (побажання) слоти.
5. **Розклад.** Згенеруйте його (`/admin?resource=generator`) або внесіть вручну в постійний шаблон (`/admin?resource=permanent-schedule`).
6. **Classroom** (за потреби). У вікні складу групи додайте список студентів (`POST /api/classroom/groups/{id}/students/bulk`). Прив'язка курсу створюється під час першої синхронізації студента.

### 10.2 Через API

```bash
TOKEN=$(curl -s -X POST http://localhost:8000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"<ваш пароль>"}' | jq -r .access_token)

curl -X POST http://localhost:8000/api/admin/teachers \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Тестовий Т.Т.","full_name":"Тестовий Тест Тестович","room":"214"}'

curl -X POST http://localhost:8000/api/admin/groups \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"ДЕМО-11","year_of_admission":2026,"curator_id":<id викладача>}'
```

Повний перелік полів — у [API.md](API.md#5-довідники).

### 10.3 Через імпорт з `kre.dp.ua`

Імпортер (`services/importer/differ.py`) сам створює групу, предмет або викладача, якщо назви з сайту коледжу немає ні в довіднику, ні в аліасах. Після першого імпорту нового семестру перегляньте нові записи в довідниках:

- якщо це новий запис — доповніть його (куратор, рік вступу, повне ім'я);
- якщо це той самий викладач з іншим написанням («Тестовий Т. Т.» замість «Тестовий Т.Т.») — створіть аліас (`POST /api/aliases`, лише `admin`), а дубль деактивуйте. Наступні імпорти потраплять в існуючий запис.

### 10.4 Чекліст для нової групи

- [ ] Група існує і активна, є куратор.
- [ ] Навантаження проходить `precheck`: якщо пар забагато чи замало, генератор одразу назве групу і різницю. Групи з навантаженням менше 32 пар за 2 тижні можуть мати 2-парні дні.
- [ ] «Виховна година»: 2 пари, Чт, 4-та пара, веде куратор.
- [ ] Група з'явилася в `GET /api/groups` і на `/groups`. Сторінка `/group/<назва>` оновлюється через ISR протягом хвилини, список груп — до 30 хвилин.

## 11. Типові проблеми

| Симптом | Причина й рішення |
|---|---|
| `ValueError: JWT_SECRET_KEY must be overridden in production!` | Продакшн-режим з типовим секретом. Задайте власний `JWT_SECRET_KEY` |
| Не створюється адміністратор у продакшні | Немає `ADMIN_PASSWORD`. У лозі буде помилка про це |
| Генератор одразу відповідає `400` | Спрацював `precheck`. Текст помилки називає групу або викладача і скільки пар бракує чи зайве |
| Генерація закінчилась `INFEASIBLE` | У чернетці є `generation.diagnostics` з конфліктним ядром. Послабте хоча б один пункт (див. [CP-SAT.md](CP-SAT.md#8-діагностика-конфліктів-infeasible)) |
| Помилка R15 на Heroku під час генерації | Перевищення пам'яті. Солвер уже обмежено двома воркерами й 350 МБ. Можна винести його в окремий процес через `SOLVER_USE_SUBPROCESS=true` |
| Після зміни `NEXT_PUBLIC_API_URL` фронтенд ходить на стару адресу | Змінна вбудовується під час збірки. Запустіть новий деплой |
| Push не приходять локально | У `npm run dev` Service Worker вимкнено. Перевіряйте на `npm run build && npm run start` і через HTTPS або localhost |
| Студент бачить замок замість посилання на пару | Він не підключив Classroom своєї групи або акаунт не з дозволеного домену |
