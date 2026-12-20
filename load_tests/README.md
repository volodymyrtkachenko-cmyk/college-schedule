# Навантажувальні тести бекенду

Набір відтворюваних тестів, щоб знати межу прочності FastAPI-бекенду (Heroku) і бази (Neon)
до того, як її знайдуть студенти в понеділок о 8:25.

> ⚠️ **Не запускайте load/spike/stress/breakpoint проти `rozklad-dfkr.pp.ua` чи Heroku.**
> Важкі профілі самі відмовляються стартувати на продакшн-доменах (`lib/config.js`, `locustfile.py`).
> Для продакшну є лише `k6/prod-smoke-safe.js`: 1 користувач, 20 запитів, потрібен `CONFIRM_PROD=yes`.

## Що всередині

| Файл | Що імітує | Профілі |
|---|---|---|
| `k6/student-read.js` | Студенти: тиждень/день своєї групи, ДЗ (статус Classroom), перемикання групи, розклад викладача. Повторні відкриття йдуть з `If-None-Match`, як у браузері | `smoke` 2 VU · `load` до 100 VU · `spike` 0→250 VU за 10 с |
| `k6/mixed-stress.js` | Читання під час правок адміна: кожні 2 с пару скасовують і відновлюють, кеш групи скидається (як під час імпорту чи синхронізації) | `stress` 60 запитів/с · `breakpoint` 20→400 запитів/с до порушення SLA |
| `k6/admin-ratelimit.js` | Перебір пароля адміна і PIN-коду викладача | один профіль |
| `k6/prod-smoke-safe.js` | Безпечна перевірка, що прод відповідає | 1 VU, 20 запитів |
| `locust/locustfile.py` | Той самий студентський сценарій на Locust (для порівняння) | `-u/-r/-t` |
| `tools/latency_proxy.py` | TCP-проксі із затримкою між API і Postgres (імітація мережі Heroku → Neon) | `--delay-ms` |

**Чому k6 основний.** Пороги SLA (`thresholds`) і зупинка тесту при їх порушенні вбудовані, один процес
k6 тримає сотні VU без помітного навантаження на машину. Locust зручний, якщо хочеться писати сценарії
на Python, але при 250+ користувачах сам генератор упирається в GIL. Тому Locust тут — для порівняння.

## SLA (пороги)

| Профіль | p95 | Помилки |
|---|---|---|
| smoke, load | < 500 мс | < 1 % |
| spike | < 1500 мс | < 1 % |
| stress / breakpoint (читання) | < 800 мс | < 1 % |
| ratelimit | ≤ 15 пропущених спроб з 80, 0 відповідей 5xx | — |

## Як запустити локально

```bash
# 1. Postgres (будь-який спосіб; приклад для встановленого PostgreSQL 16)
initdb -D /tmp/pgdata -A trust -U postgres && pg_ctl -D /tmp/pgdata -o "-p 5433" -l /tmp/pg.log start
psql -h localhost -p 5433 -U postgres -c "create user college_schedule with password 'local-load-only'"
psql -h localhost -p 5433 -U postgres -c "create database college_schedule owner college_schedule"

# 2. Міграції. Перший старт API сам заповнить базу постійним розкладом (25 груп, 46 викладачів).
cd backend
export DATABASE_URL=postgresql+psycopg://college_schedule:local-load-only@localhost:5433/college_schedule
alembic upgrade head

# 3. (Рекомендовано) мережна затримка до бази, як між Heroku і Neon: +5 мс в кожен бік
python ../load_tests/tools/latency_proxy.py --listen 5434 --target 127.0.0.1:5433 --delay-ms 5 &
export DATABASE_URL=postgresql+psycopg://college_schedule:local-load-only@localhost:5434/college_schedule

# 4. API в одному процесі, як на Heroku. RUN_CRON=false — без звернень до kre.dp.ua і Google.
RUN_CRON=false AUTO_IMPORT_ENABLED=false ADMIN_PASSWORD=local-load-admin-pass \
  uvicorn app.main:app --host 127.0.0.1 --port 8000 --log-level warning

# 5. Тести (з кореня репозиторію). K6_NO_USAGE_REPORT вимикає телеметрію k6.
export K6_NO_USAGE_REPORT=true
k6 run -e BASE_URL=http://127.0.0.1:8000 -e PROFILE=smoke load_tests/k6/student-read.js
k6 run -e BASE_URL=http://127.0.0.1:8000 -e PROFILE=load  load_tests/k6/student-read.js
k6 run -e BASE_URL=http://127.0.0.1:8000 -e PROFILE=spike load_tests/k6/student-read.js
k6 run -e BASE_URL=http://127.0.0.1:8000 -e PROFILE=stress -e ADMIN_PASSWORD=local-load-admin-pass load_tests/k6/mixed-stress.js
k6 run -e BASE_URL=http://127.0.0.1:8000 -e PROFILE=breakpoint -e ADMIN_PASSWORD=local-load-admin-pass load_tests/k6/mixed-stress.js
k6 run -e BASE_URL=http://127.0.0.1:8000 load_tests/k6/admin-ratelimit.js   # потім зачекайте хвилину перед входом адміна

# Locust
locust -f load_tests/locust/locustfile.py --host http://127.0.0.1:8000 --headless -u 100 -r 20 -t 2m
```

`--summary-export results/<дата>/<назва>.json` зберігає підсумок для порівняння.

## Результати 20.12.2026 (локально, Postgres 16 через проксі +5 мс, 1 процес uvicorn)

«До» — код `main` (60a4956) з FastAPI 0.115.6. «Після» — ця гілка з FastAPI 0.168.3.
Сирі підсумки: `results/2026-12-20/*.json`.

| Сценарій | Версія | Запитів/с | p50 | p95 | p99 | Помилки |
|---|---|---|---|---|---|---|
| spike 250 VU | до | 144.5 | 2.0 мс | 76.3 мс | 148.7 мс | 0 % |
| spike 250 VU | після | 146.9 | 1.1 мс | **34.1 мс** | 125.7 мс | 0 % |
| ↳ статус ДЗ (Classroom) | до → після | | 61 → 1.2 мс | 80.5 → **45.8 мс** | | |
| load 100 VU | після | 48.8 | 1.0 мс | 47.4 мс | 117.8 мс | 0 % |
| stress 60 зап./с + правки | до | 60.8 | 2.5 мс | 87.9 мс (читання) | 240 мс | 0 % |
| stress 60 зап./с + правки | після | 60.8 | 2.3 мс | **68.5 мс** (читання) | 245 мс | 0 % |
| breakpoint 20→400 зап./с | до | 183.6 сер. | 52.7 мс | 727 мс | 15.2 с | **1.1 %, тест зупинено на ~375 зап./с** |
| breakpoint 20→400 зап./с | після | 203.4 сер. | 25.3 мс | 530 мс | 7.4 с | **0.33 %, дійшов до 400 зап./с** |
| ratelimit (80 спроб) | після | — | — | — | — | 65 відсічено (429), 15 пропущено, 0 × 5xx |
| Locust, 100 користувачів | після | 29.8 | 2 мс | 59 мс | 150 мс | 0 % |

Без затримки до бази (чистий localhost, «до») spike давав p95 8.7 мс, тому ці цифри завищено оптимістичні.

**Як читати.** Кожен VU робить паузи 2–5 с, тому 250 VU ≈ 150 запитів/с, а це більше, ніж увесь коледж
(25 груп) згенерує навіть у пік. Справжня межа — breakpoint: один процес на цій машині тримає ~400 запитів/с.
Heroku-dyno повільніший за цю машину, а Neon може бути далі, ніж 10 мс RTT, тож для продакшну
закладайте запас у 3–5 разів (≈ 80–130 запитів/с на один dyno).

### Що знайдено й виправлено завдяки цим тестам

1. **Глухий кут пулу з'єднань після оновлення FastAPI.** Починаючи з FastAPI 0.118 сесія БД запиту
   закривається лише після завершення `BackgroundTasks`. `/schedule/today` і `/schedule/week` запускали
   синхронізацію Classroom як BackgroundTask, а вона бере друге з'єднання. Під спайком усі 7 з'єднань
   пулу тримали запити, що чекали восьмого: p99 15 с, 0.6–1.7 % помилок. Синхронізацію відв'язано від запиту
   (`app/core/background.py`), генератор розкладу віддає з'єднання до початку довгої роботи.
   Регресійний тест: `test_public_schedule_does_not_wait_for_classroom_sync`.
2. **Статус ДЗ для гостей щоразу робив ~6 запитів у БД** (і перебудовував завдання, які гостю однаково
   не показуються). Тепер гостьова відповідь кешується на 10 с і скидається при будь-якій зміні групи:
   p50 61 мс → 1.2 мс.
3. `connect_timeout=10` для Postgres: недоступна база більше не «вішає» запити до таймауту роутера Heroku (30 с).
4. CORS тепер віддає `ETag`/`Date` фронтенду: клієнтський ETag-кеш і синхронізація годинника запрацювали.

### Що ще можна зробити (не зроблено, потребує вашого рішення)

- `statement_timeout` для Postgres. Через пулер Neon (PgBouncer) параметр `options` у рядку підключення, як правило, не підтримується,
  тому краще задати його на рівні ролі: `ALTER ROLE ... SET statement_timeout = '30s'`.
- Другий процес uvicorn (`--workers 2` або другий dyno). Кеші в пам'яті та фонові цикли (RUN_CRON) зараз
  розраховані на один процес, тому це окрема задача.
- Зібрати метрики реального Heroku: `heroku logs --ps router` дає `service=` (час обробки) для кожного запиту.
