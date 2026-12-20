# Runbook: що робити, коли щось зламалось

Сайт розкладу ДФКР: фронтенд Next.js на Vercel, API FastAPI на Heroku, PostgreSQL на Neon.
Тут — покрокові дії для чергових збоїв. Кожен розділ: **симптоми → перевірка → що робити → як переконатися, що минуло**.

> Правило №1: перед будь-якою ручною зміною в продакшн-БД зробіть експорт (розділ 7).
> Правило №2: нічого не пушити в `main` і не деплоїти «на гарячу» без рішення власника.

`<APP>` нижче — ім'я застосунку на Heroku (`heroku apps`), `$DATABASE_URL` — рядок підключення до Neon
(`heroku config:get DATABASE_URL -a <APP>`; не вставляйте його в чати й тікети).

---

## 0. Швидка діагностика за 2 хвилини

1. **Стан системи:**
   ```bash
   curl -s https://<API>/api/health/ready | python3 -m json.tool
   ```
   | `status` | HTTP | Що означає |
   |---|---|---|
   | `ok` | 200 | Усе працює |
   | `degraded` | 200 | Сайт працює, але щось потребує уваги (див. `checks`) |
   | `fail` | 503 | БД недоступна або схема відстає від коду — сайт фактично лежить |

   Що дивитись у `checks`:
   - `database` — `latency_ms` > 500 означає, що Neon «прокидається» або перевантажений;
   - `migrations` — `ok` / `ahead` (БД новіша за код: нормально кілька секунд під час релізу) / `behind` (міграція не пройшла → розділ 2);
   - `classroom` — `last_success_at`, `age_minutes`, `accounts_with_errors`; `stale` → розділ 1;
   - `import` — `error` означає, що останній автоімпорт із сайту коледжу впав;
   - `generation` — `stuck` > 0 → розділ 4;
   - `storage` — `size_mb`, а якщо задано `DB_SIZE_LIMIT_MB`, то `used_percent` (`warning` ≥ 80 %, `full` ≥ 95 %) → розділ 3;
   - `pool` — `in_use` близько до `DB_POOL_SIZE + DB_MAX_OVERFLOW` (типово 3 + 4 = 7) → з'єднання закінчуються, розділ 5.

   Відповідь кешується на 10 с, тож частий опитувач не навантажує БД.

2. **Логи.** У продакшні кожен рядок — JSON з полями `ts`, `level`, `logger`, `msg`, `request_id`, `job`:
   ```bash
   heroku logs --tail -a <APP> | grep '"level": "ERROR"'
   heroku logs -n 1500 -a <APP> | grep '<request_id>'          # увесь шлях одного запиту
   heroku logs -n 1500 -a <APP> | grep '"job": "classroom_sync"' # фоновий синк
   ```
   - `request_id` збігається з `request_id` у логах роутера Heroku (беремо заголовок `X-Request-ID`)
     і повертається клієнту в заголовку відповіді та в тілі помилки 500 — користувач може його надіслати.
   - Фонові задачі мають `request_id` виду `job-classroom_sync-1a2b3c4d`: усі рядки одного циклу.
   - Синк, запущений відкриттям сторінки, має `job: classroom_sync_on_demand` і **той самий** `request_id`, що й запит.
   - Рядок `app.http` з `event: http_request` — це access-лог із `status` і `duration_ms` (рядок запиту `?...` не пишеться).
   - Локально логи текстові; `LOG_FORMAT=json` вмикає JSON будь-де.

3. **Останні релізи:** `heroku releases -a <APP>` і `heroku releases:output vNN -a <APP>`.

---

## 1. Упала синхронізація з Google Classroom

**Симптоми:** немає нових ДЗ і посилань на пари; `checks.classroom.status = "stale"`; зростає `accounts_with_errors`.

**Перевірка**
1. Логи циклу:
   ```bash
   heroku logs -n 3000 -a <APP> | grep -E '"job": "classroom_sync' | tail -50
   ```
   Шукайте `token refresh failed`, `courses_http_403/429`, `rolled back this account only`, `Auto-sync timed out`.
2. Стан акаунтів (тільки читання):
   ```sql
   SELECT group_id,
          count(*) FILTER (WHERE is_active)                          AS active,
          count(*) FILTER (WHERE needs_relink)                       AS needs_relink,
          count(*) FILTER (WHERE last_error IS NOT NULL)             AS with_error,
          max(last_synced_at)                                        AS last_ok,
          min(next_attempt_at) FILTER (WHERE next_attempt_at > now()) AS next_try
   FROM classroom_credentials GROUP BY group_id ORDER BY last_ok NULLS FIRST;

   SELECT left(last_error, 60) AS error, count(*) FROM classroom_credentials
   WHERE last_error IS NOT NULL GROUP BY 1 ORDER BY 2 DESC;

   SELECT value FROM settings WHERE key = 'classroom_auto_sync_heartbeat';
   ```
3. Чи не тримає «завислий» процес блокування циклу (ключ `74829104`):
   ```sql
   SELECT l.pid, a.state, now() - a.state_change AS idle_for, left(a.query, 60)
   FROM pg_locks l JOIN pg_stat_activity a USING (pid)
   WHERE l.locktype = 'advisory' AND l.objid = 74829104;
   ```

**Що робити**
| Причина | Дія |
|---|---|
| `missing_client_secret` у всіх | На Heroku зник `GOOGLE_CLIENT_SECRET`. Відновити змінну може лише власник (`heroku config`); після цього записи відновляться самі на наступному циклі. |
| `needs_relink`, `invalid_grant` | Студент відкликав доступ або змінив пароль. Лікується лише повторним входом цього студента через Google на сайті. |
| `courses_http_429` / `5xx` / `network_error` | Тимчасово з боку Google. Нічого не робити: у кожного акаунта є backoff (15 хв → до 4 год). |
| `sync_error: <Тип>` | Синк цього акаунта впав посеред запису й **був відкочений лише для нього**; інші акаунти групи збережені. Знайдіть рядок `rolled back this account only` з тим самим `request_id` і подивіться тип помилки. |
| Блокування 74829104 тримає `idle` процес довше 10 хв | `heroku ps:restart worker -a <APP>` (або `web`, якщо `RUN_CRON=true` на web). Блокування звільниться разом із з'єднанням. |
| Цикл узагалі не стартує | Перевірте `RUN_CRON` і що процес `worker` запущений: `heroku ps -a <APP>`. |

Примусово синхронізувати одну групу: адмін-панель → Classroom → «Синхронізувати зараз»
(`POST /api/classroom/groups/{id}/sync-now`). Усі групи: `POST /api/classroom/sync-all` з токеном адміна.

**Готово, коли** `checks.classroom.status = "ok"` і `age_minutes` менше інтервалу циклу (удень 10 хв).

---

## 2. Зламалась міграція

**Симптоми:** реліз на Heroku у стані `failed`; або `checks.migrations.status = "behind"` і `/api/health/ready` повертає 503.

Як влаштовано: `Procfile` → `release: alembic upgrade head`. Усі міграції йдуть **в одній транзакції**:
якщо будь-яка падає, PostgreSQL відкочує все, а Heroku не перемикає трафік на новий код. Тобто
впала міграція = сайт працює на старій версії зі старою схемою. Це безпечний стан.

**Перевірка**
```bash
heroku releases -a <APP>
heroku releases:output vNN -a <APP>   # текст помилки Alembic/PostgreSQL
```
```sql
SELECT version_num FROM alembic_version;
```

**Типові причини й дії**
| Помилка | Що робити |
|---|---|
| `lock timeout` / `canceling statement due to lock timeout` | Міграцію заблокувала довга транзакція (нові міграції ставлять `lock_timeout = 10s`, щоб не вішати сайт). Знайдіть її запитом з розділу 5, дочекайтеся завершення й перезапустіть реліз: `heroku releases:retry -a <APP>`. |
| `could not create unique index` / `duplicate key` | У даних є дублікати, яких міграція не очікувала. **Не правте прод навмання**: зробіть експорт (розділ 7), відтворіть на копії, допишіть очищення в міграцію й випустіть новий реліз. |
| `column ... does not exist` / `relation ... already exists` | Схема продакшну розійшлася з історією міграцій (ручні зміни). Порівняйте `pg_dump --schema-only` з локальною базою після `alembic upgrade head`. |

**Відкат коду й схеми**
1. Код: `heroku rollback vNN -a <APP>` — повертає попередню збірку, **схему БД не чіпає**.
2. Схема (лише якщо нова міграція вже застосувалась і саме вона заважає):
   ```bash
   heroku run -a <APP> -- alembic downgrade -1
   ```
   Перевірено локально: останні 14 міграцій (від `20261030_revert_academic_terms` до
   `20261220_db_audit_hardening`) відкочуються і накочуються знову без різниці в схемі. Глибше відкат
   **не працює**: `20261030_revert_academic_terms` має порожній `downgrade`. Для глибшого повернення —
   лише відновлення з бекапу (розділ 7).
3. Перед відкатом міграції, що видаляє дані (наприклад, дублікати студентів у `20261220_db_audit_hardening`),
   майте на увазі: `downgrade` повертає індекси й обмеження, але не видалені рядки.

**Як не допустити:** CI вже накочує всі міграції на чистий PostgreSQL і перевіряє, що схема після
`alembic upgrade head` збігається з моделями (`tests/test_db_postgres.py`). Новий індекс чи колонка, додані
лише в модель або лише в міграцію, зламають цей тест ще до злиття.

**Готово, коли** `checks.migrations.status = "ok"` і реліз у `heroku releases` має статус succeeded.

---

## 3. Переповнилась база даних

**Симптоми:** помилки `could not extend file`, `disk full`, `project size limit exceeded` (Neon);
`checks.storage.status = "warning" | "full"` (якщо задано `DB_SIZE_LIMIT_MB` — ліміт вашого плану Neon у МБ).

**Перевірка: хто займає місце**
```sql
SELECT relname AS table,
       pg_size_pretty(pg_total_relation_size(relid)) AS total,
       pg_size_pretty(pg_indexes_size(relid))        AS indexes,
       n_live_tup, n_dead_tup
FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 15;
```

**Що росте без меж і як чистити** (спершу експорт, розділ 7; кожну чистку спершу прогнати на копії, потім — у транзакції з перевіркою кількості рядків):
| Таблиця | Чому росте | Кандидат на чистку |
|---|---|---|
| `schedule_publication_snapshots` | Знімки кожної публікації | Уже чиститься автоматично (старші за поріг, крім 5 останніх публікацій). |
| `imported_schedule_changes` | Нова `version` на кожен імпорт | Видаляти неопубліковані версії за минулі дати: `DELETE FROM imported_schedule_changes WHERE NOT is_published AND date < current_date - 60;` |
| `dated_edits` | Історія ручних правок, не чиститься | Старші за семестр: `DELETE FROM dated_edits WHERE created < now() - interval '180 days';` (зникне можливість відкотити ці правки) |
| `lesson_note_revisions` | Історія приміток | Старі ревізії архівних приміток — лише після погодження, бо це аудит. |
| `token_blocklist` | Відкликані токени | Чиститься автоматично (старші за 7 днів). |

Після великих видалень: `VACUUM (ANALYZE) <таблиця>;` (місце повернеться для повторного використання;
щоб віддати його ОС, потрібен `VACUUM FULL`, який блокує таблицю — лише в нічне вікно).

**Якщо БД уже не приймає записи:** сайт продовжує віддавати розклад із кешу й читань; зупиніть
фонові записи (`heroku ps:scale worker=0 -a <APP>`), почистіть, поверніть воркер.

**Готово, коли** `checks.storage.status = "ok"` і запис (наприклад, зміна налаштування в адмінці) проходить.

---

## 4. Зависла генерація розкладу

**Симптоми:** чернетка годинами в статусі «Генерується»; `checks.generation.stuck > 0`
(генерація триває довше 30 хв).

Як влаштовано: генератор (OR-Tools) працює в процесі веб-сервера; прогрес пишеться в
`schedule_drafts.data.generation` не частіше ніж раз на 5 с. Під час старту застосунку всі чернетки
`GENERATING` автоматично стають `TIMEOUT`. Окремий процес для солвера (`SOLVER_USE_SUBPROCESS`) **вимкнений
за рішенням власника** — не вмикайте без його згоди.

**Перевірка**
```sql
SELECT id, name, status, created_at,
       data->'generation'->>'phase'            AS phase,
       data->'generation'->>'progress_percent' AS pct,
       data->'generation'->>'started_at'       AS started_at
FROM schedule_drafts WHERE status = 'GENERATING' ORDER BY id;
```
```bash
heroku logs -n 2000 -a <APP> | grep -E 'Schedule generation|generator'
heroku ps -a <APP>     # чи не перезапускався dyno (R14/R15 — нестача пам'яті)
```

**Що робити**
1. Якщо `started_at` старший за 30 хв, а `pct` не змінюється — процес, що генерував, уже мертвий
   (перезапуск dyno, нестача пам'яті). Позначте чернетку:
   ```sql
   UPDATE schedule_drafts SET status = 'FAILED' WHERE id = <ID> AND status = 'GENERATING';
   ```
   або просто перезапустіть web-dyno (`heroku ps:restart web -a <APP>`) — старт сам переведе всі `GENERATING` у `TIMEOUT`.
   Перезапуск перериває й генерацію, що ще йде, тому спершу перевірте `pct`.
2. Якщо в логах R14/R15 — генерація впирається в пам'ять dyno. Зменшіть обсяг (менше груп за раз, коротший
   ліміт часу) або обговоріть із власником окремий процес солвера.
3. Якщо генерація закінчилась `INFEASIBLE` — це не зависання: у чернетці є пояснення, які обмеження конфліктують.

**Готово, коли** `checks.generation.stuck = 0`, а нова генерація доходить до `DRAFT`.

---

## 5. «Інша зміна розкладу ще зберігається» (HTTP 503) і вичерпаний пул з'єднань

**Симптоми:** адмінка показує 503 з цим текстом; у логах `event: db_busy`; `checks.pool.in_use` на максимумі.

Як влаштовано: усі записи розкладу (публікація, правки, версії, примітки) беруть одне блокування
(`pg_advisory_xact_lock(424243)`). Раніше запит чекав на нього без кінця й тримав з'єднання з пулу навіть після
того, як Heroku обірвав запит через 30 с. Тепер чекання обмежене `DB_LOCK_TIMEOUT_SECONDS` (типово 20 с),
після чого клієнт отримує 503 з `Retry-After: 5`, а з'єднання повертається в пул.

**Хто тримає блокування**
```sql
SELECT a.pid, a.state, now() - a.xact_start AS in_tx, now() - a.state_change AS idle_for,
       left(a.query, 80) AS last_query
FROM pg_locks l JOIN pg_stat_activity a USING (pid)
WHERE l.locktype = 'advisory' AND l.objid IN (424243, 424242, 74829104) AND l.granted;
-- 424243 — запис розкладу, 424242 — імпорт, 74829104 — цикл синку Classroom

SELECT pid, state, now() - state_change AS idle_for, left(query, 80)
FROM pg_stat_activity
WHERE datname = current_database() AND state = 'idle in transaction'
ORDER BY state_change;
```

**Що робити**
- Одиничні 503 під час публікації/імпорту — норма: користувач повторює дію.
- Транзакція `idle in transaction` понад 5 хв — це баг або завислий процес. Знайдіть його `request_id`
  у логах за часом і завершіть з'єднання: `SELECT pg_terminate_backend(<pid>);` (транзакція відкотиться повністю).
- Пул вичерпаний постійно — подивіться `duration_ms` у рядках `http_request`: які запити повільні.

---

## 6. Повільні запити

1. Рядки `app.http` з великим `duration_ms`:
   ```bash
   heroku logs -n 5000 -a <APP> | grep '"event": "http_request"' | python3 -c '
   import sys, json
   rows = [json.loads(l[l.index("{"):]) for l in sys.stdin if "{" in l]
   for r in sorted(rows, key=lambda r: -r["duration_ms"])[:15]:
       print(r["duration_ms"], r["status"], r["path"], r["request_id"])'
   ```
2. План запиту на копії бази: `EXPLAIN (ANALYZE, BUFFERS) <запит>` (на продакшні — лише для SELECT).
3. Невикористані індекси (кандидати на видалення) і таблиці без індексів:
   ```sql
   SELECT relname, indexrelname, idx_scan FROM pg_stat_user_indexes ORDER BY idx_scan, relname LIMIT 20;
   SELECT relname, seq_scan, idx_scan FROM pg_stat_user_tables ORDER BY seq_scan DESC LIMIT 10;
   ```

---

## 7. Бекапи, експорт і відновлення

Є два незалежні механізми:

| | `scripts/db_backup.py` | `scripts/schedule_export.py` |
|---|---|---|
| Що | Повний `pg_dump` схеми `public` | Розклад + налаштування в JSON.gz |
| Секрети | Містить усе (токени Classroom зашифровані, хеші паролів) | Не містить акаунтів, токенів, push-підписок, студентів, PIN |
| Перевірка | Відновлення в тимчасовий кластер + звірка кількості рядків **і MD5 вмісту** кожної таблиці | SHA-256 кожної таблиці; `verify` — міграції на порожній БД + відновлення + звірка |
| Відновлення | `pg_restore` у нову базу | `restore` однією транзакцією, лише таблиці розкладу |
| Ротація | `--keep N` (типово 14) | `--keep N` (типово 14) |

Neon також має власне відновлення на момент часу (point-in-time restore / гілки). Глибину історії
залежить від плану — перевірте в консолі Neon, це найшвидший спосіб «відмотати» всю БД.

**Щоденний експорт розкладу** (з машини з доступом до БД; не з тимчасового диска Heroku):
```bash
cd backend
DATABASE_URL=... python -m scripts.schedule_export export --dir /secure/exports --keep 30
```

**Перевірка відновлення (restore drill), раз на тиждень або перед ризиковою зміною.** Потрібна
**порожня** база (локальний PostgreSQL, тимчасова гілка Neon) — продакшн не підійде, скрипт відмовиться:
```bash
createdb drill_db
python -m scripts.schedule_export verify /secure/exports/schedule-export-<дата>.json.gz \
    --scratch-url postgresql+psycopg://user:pass@localhost/drill_db
# {"ok": true, "tables": 26, "rows": 567, "mismatched": []}
```

**Повний дамп з перевіркою:**
```bash
DATABASE_URL=... python3 backend/scripts/db_backup.py --dir /secure/backups --keep 14
python3 backend/scripts/db_backup.py --self-test   # перевірка самого скрипта на вигаданих даних
```

**Відновлення розкладу після аварії** (стерли/зіпсували розклад, заміни, налаштування):
1. Зробіть свіжий експорт поточного стану (щоб можна було повернутися).
2. Переконайтеся, що схема та сама: `SELECT version_num FROM alembic_version;` має збігатися з
   `alembic_revision` у файлі (інакше скрипт відмовиться; `--allow-revision-mismatch` — лише якщо розумієте наслідки).
3. ```bash
   python -m scripts.schedule_export restore FILE --url "$DATABASE_URL" --yes-replace-schedule
   ```
   - таблиці розкладу (версії, розклад, заміни, періоди, навчальні плани, чернетки, публікації, імпорт,
     події, примітки, історія правок, аліаси) замінюються вмістом файлу;
   - групи, викладачі, предмети, факультети, налаштування лише оновлюються й додаються, нічого не видаляється
     (на них посилаються акаунти Classroom і користувачі);
   - посилання на користувачів, яких немає в цій БД, стають порожніми;
   - будь-яка помилка → повний відкат, БД лишається як була.
4. Перезапустіть web, щоб скинути кеші в пам'яті: `heroku ps:restart web -a <APP>`.

---

## 8. Змінні оточення, додані в цьому аудиті

| Змінна | Типово | Призначення |
|---|---|---|
| `LOG_FORMAT` | `json` на Heroku, `text` локально | Формат логів |
| `LOG_UVICORN_ACCESS` | вимкнено в JSON-режимі | `true` — повернути стандартний access-лог uvicorn (дублює `http_request`) |
| `DB_LOCK_TIMEOUT_SECONDS` | `20` | Скільки запис розкладу чекає на блокування; `0` — без межі (стара поведінка) |
| `CLASSROOM_STALE_HOURS` | `6` | Після скількох годин без успішного синку `/ready` показує `stale` |
| `DB_SIZE_LIMIT_MB` | не задано | Ліміт плану Neon; вмикає `used_percent` у `/ready` |
| `HEALTH_DB_TIMEOUT_SECONDS` | `3` | Тайм-аут перевірки БД у `/ready` |
| `HEALTH_READY_CACHE_SECONDS` | `10` | Кеш відповіді `/ready` |

Жодну з них не обов'язково задавати: типові значення безпечні.
