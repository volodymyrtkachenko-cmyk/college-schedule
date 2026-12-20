# Архітектура системи «Розклад занять ДФКР»

> Документ описує стан гілки `main` на 20 грудня 2026 року (коміт `60a4956`). Усі назви модулів, таблиць і параметрів узято з коду. Якщо код змінився, правдою вважається код.

## Зміст

1. [Загальна картина](#1-загальна-картина)
2. [Компоненти](#2-компоненти)
3. [Потоки даних](#3-потоки-даних)
4. [Модель даних](#4-модель-даних)
5. [Кешування та PWA](#5-кешування-та-pwa)
6. [Фонові процеси](#6-фонові-процеси)
7. [Безпека](#7-безпека)
8. [Ключові архітектурні рішення](#8-ключові-архітектурні-рішення)

---

## 1. Загальна картина

Система складається з двох застосунків у одному репозиторії:

| Частина | Каталог | Технології | Де працює |
|---|---|---|---|
| Фронтенд (PWA) | `frontend/` | Next.js 14 (App Router, SSR/ISR), React 18, TypeScript strict, Tailwind CSS, Framer Motion, `@ducanh2912/next-pwa` | Vercel, домен `rozklad-dfkr.pp.ua` |
| Бекенд (API) | `backend/` | Python 3.12, FastAPI, SQLAlchemy 2.0 (async), Alembic, Google OR-Tools CP-SAT, httpx, selectolax, PyJWT, Argon2, SlowAPI, Fernet, pywebpush | Heroku (процеси `web`, `worker`, `release`) |
| База даних | — | PostgreSQL (драйвер `psycopg`) | Neon |

Зовнішні системи: сайт коледжу `kre.dp.ua` (джерело офіційного розкладу і замін), Google Classroom API та Google OAuth (завдання, оцінки, склад груп), служби Web Push браузерів.

```mermaid
flowchart LR
    subgraph Client["Браузер / встановлена PWA"]
        UI["Next.js клієнт<br/>React + Service Worker"]
    end

    subgraph Vercel["Vercel"]
        SSR["Next.js SSR/ISR<br/>/, /group/[code], /teacher/[slug],<br/>/bells, sitemap, .ics"]
    end

    subgraph Heroku["Heroku"]
        API["FastAPI (web)<br/>uvicorn, 1 процес"]
        BG["Фонові цикли<br/>імпорт · Classroom · push"]
        SOLVER["CP-SAT солвер<br/>OR-Tools 9.15"]
    end

    DB[("PostgreSQL<br/>Neon")]
    KRE["kre.dp.ua<br/>HTML-таблиці розкладу"]
    GC["Google Classroom API<br/>+ OAuth 2.0"]
    WP["Web Push сервіси<br/>браузерів"]

    UI -- "fetch JSON, ETag" --> API
    UI -- "HTML, статика" --> SSR
    SSR -- "SSR-запити до API" --> API
    API <--> DB
    API -- "BackgroundTasks / ProcessPool" --> SOLVER
    BG <--> DB
    BG -- "httpx" --> KRE
    BG -- "httpx, OAuth refresh" --> GC
    API -- "обмін коду OAuth" --> GC
    BG -- "VAPID" --> WP
    WP -. "сповіщення" .-> UI
```

## 2. Компоненти

### 2.1 Фронтенд (`frontend/`)

| Шар | Де шукати | Що робить |
|---|---|---|
| Сторінки | `app/` | `page.tsx` (головна), `group/[code]`, `teacher/[slug]`, `bells`, `groups`, `teachers`, `statistics`, `educational-process`, `atlas`, `calendar/[kind]/[file]` (експорт `.ics`), `admin`, `login`, `settings`, `~offline` |
| Головний екран | `components/SchedulePageClient.tsx`, `components/schedule/` | Координатор екрана, хуки вибору групи, завантаження тижня, навігація клавіатурою |
| Картка пари | `components/LessonCard.tsx`, `components/lesson-card/` | Онлайн-посилання, бейджі статусів, завдання Classroom, блок двох викладачів |
| Адмінка | `components/admin/` | Редактори розкладу, генератор, імпорт, довідники, версії, історія публікацій |
| Клієнт API | `lib/api/` (`client.ts`, `schedule.ts`, `classroom.ts`, `planning.ts`) | Токени, ETag-кеш, оновлення сесії, типи відповідей |
| SSR-клієнт | `lib/ssrApi.ts`, `lib/site.ts` | Запити з серверу Next.js до API з повтором і запасною адресою |
| Чиста логіка | `lib/lesson-card/`, `lib/schedule/` | Київський час, дедлайни, розбір завдань, агрегація, експорт календаря |

Частота ISR-оновлення задана в самих сторінках: група і викладач — 60 с, головна — 300 с, списки груп і викладачів — 1800 с, `sitemap` — 3600 с.

### 2.2 Бекенд (`backend/app/`)

```mermaid
flowchart TB
    main["main.py<br/>FastAPI, CORS, GZip, lifespan"]
    subgraph routers["routers/ — тонкий HTTP-шар"]
        r1["schedule, schedule_now,<br/>schedule_dated, schedule_template"]
        r2["directory, aliases,<br/>curriculums, teacher_constraints"]
        r3["generator, drafts,<br/>schedule_versions"]
        r4["admin_import, settings,<br/>terms, schedule_periods, events"]
        r5["classroom/ (sync, accounts,<br/>diagnostics), push, lesson_notes"]
        r6["auth, users, health,<br/>statistics, educational_process"]
    end
    subgraph services["services/ — бізнес-логіка"]
        s1["projection.py<br/>шаблон + заміни → дата"]
        s2["solver.py<br/>CP-SAT модель"]
        s3["importer/<br/>fetcher · kre_parser · differ ·<br/>validation · orchestrator · worker"]
        s4["classroom/<br/>tokens · sync · parser · storage · worker"]
        s5["push.py, bells.py, cache_rev.py,<br/>learning_mode.py, statistics.py"]
    end
    core["core/<br/>security · crypto · rate_limit · time"]
    models["models/ — SQLAlchemy ORM"]
    main --> routers --> services --> models
    routers --> core
    services --> core
```

Роутери тримаються тонкими: вони перевіряють права (`require_roles`), розбирають параметри й викликають сервіси. Логіка розкладу, імпорту, синхронізації та генерації живе в `services/`.

### 2.3 Процеси Heroku (`backend/Procfile`)

| Процес | Команда | Призначення |
|---|---|---|
| `release` | `alembic upgrade head` | Міграції перед кожним релізом. Якщо міграція впала, реліз не стартує |
| `web` | `uvicorn app.main:app --proxy-headers` | HTTP API. Зі змінною `RUN_CRON=true` (типово) запускає ще й фонові цикли |
| `worker` | `python -m app.worker` | Окремий процес для фонових циклів, якщо їх винесено з `web` (`RUN_CRON=false` у web) |

## 3. Потоки даних

### 3.1 Перегляд розкладу (публічний сценарій)

```mermaid
sequenceDiagram
    autonumber
    participant B as Браузер (PWA)
    participant SW as Service Worker
    participant N as Next.js (Vercel)
    participant A as FastAPI
    participant P as projection.py
    participant D as PostgreSQL

    B->>N: GET /group/85
    N->>A: GET /api/groups (SSR, ISR 60 с)
    N-->>B: HTML + дані першого екрана
    B->>SW: GET /api/schedule/week?group_id=…
    SW->>A: NetworkOnly (дані залежать від облікових даних)
    A->>A: ETag = ревізія групи + варіант доступу
    alt If-None-Match збігся
        A-->>B: 304 Not Modified
    else дані змінились
        A->>P: fetch_week_schedule(start, group_id)
        P->>D: шаблон Schedule + ScheduleOverride + події
        P-->>A: проєкція на 5 днів
        A->>A: приховати онлайн-посилання й кабінети для гостей
        A-->>B: 200 + ETag + Last-Modified
    end
```

Розклад не зберігається «по датах». На запит `projection.py` будує його з постійного шаблону (`schedule`, тип тижня чисельник/знаменник), разових змін (`schedule_override`), періодів (`schedule_periods`), подій (`schedule_events`), скорочених днів і нотаток до занять.

Тип тижня рахує `services/week.py`: від понеділка тижня початку семестру непарні тижні — чисельник, парні — знаменник.

### 3.2 Генерація розкладу (CP-SAT)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Адмінка (GeneratorPanel)
    participant G as POST /api/generator
    participant S as solver.py
    participant D as PostgreSQL

    UI->>G: запуск (опційно разові пріоритети)
    G->>D: навантаження (curriculums) + обмеження викладачів
    G->>S: precheck() — швидка перевірка навантаження
    alt precheck знайшов проблему
        G-->>UI: 400 + перелік причин
    else
        G->>D: ScheduleDraft(status=GENERATING)
        G-->>UI: 202 + чернетка
        G->>S: solve() у фоні (потік або ProcessPool)
        loop кожні кілька секунд
            S->>S: progress JSON (фаза, %, кількість рішень)
            UI->>D: GET /api/drafts/{id} — опитування прогресу
        end
        alt OPTIMAL / FEASIBLE
            S-->>G: призначення (curriculum, день 0..9, пара 0..3)
            G->>D: ScheduleSlot × N, status=DRAFT, оцінка якості
        else INFEASIBLE
            S->>S: повторний розв'язок з літералами-припущеннями
            S-->>G: людський опис конфліктного ядра
            G->>D: status=INFEASIBLE + diagnostics
        end
    end
    UI->>G: POST /api/drafts/{id}/publish?expected_revision=…
```

Детально модель описано в [CP-SAT.md](CP-SAT.md).

### 3.3 Імпорт з `kre.dp.ua`

```mermaid
flowchart LR
    T["Таймер<br/>кожні 30 хв<br/>або кнопка в адмінці"] --> F["fetcher.py<br/>httpx"]
    F --> PZ["parsers/kre_parser.py<br/>selectolax (Lexbor)"]
    PZ --> N["normalizer.py<br/>аліаси назв"]
    N --> DF["differ.py<br/>порівняння з проєкцією"]
    DF --> V["validation.py<br/>безпека слотів"]
    V --> O["orchestrator.py<br/>чернетка імпорту"]
    O --> PUB["Публікація<br/>знімок + журнал змін"]
    PUB --> RB["Відкат<br/>publications/{id}/revert"]
```

Імпорт ніколи не змінює постійний шаблон: він пише разові зміни (`schedule_override`, `imported_schedule_changes`) у межах просканованих дат. Кожна публікація створює знімок (`schedule_publication_snapshots`), тому її можна відкотити. Нові назви груп, предметів і викладачів, яких немає в довіднику і в аліасах, `differ.py` створює автоматично.

### 3.4 Синхронізація з Google Classroom

```mermaid
sequenceDiagram
    autonumber
    participant St as Студент
    participant FE as Next.js клієнт
    participant GIS as Google Identity Services
    participant A as POST /api/classroom/sync
    participant G as Google APIs
    participant D as PostgreSQL

    St->>FE: «Підключити Classroom»
    FE->>GIS: OAuth 2.0 (code flow)
    GIS-->>FE: authorization code
    FE->>A: { code, group_id }
    A->>G: обмін коду на токени
    A->>A: перевірка домену акаунта (kre.dp.ua)
    A->>D: refresh token, зашифрований Fernet
    A->>G: courses, courseWork, studentSubmissions,<br/>announcements, teachers, topics
    A->>D: завдання, дедлайни, статуси, оцінки
    A-->>FE: session_token (JWT, 30 днів) + статистика
    Note over A,D: Далі фоновий цикл оновлює дані<br/>з адаптивним інтервалом
```

## 4. Модель даних

У базі 33 таблиці, історію схеми ведуть 67 міграцій Alembic (`backend/alembic/versions/`). Основні зв'язки:

```mermaid
erDiagram
    FACULTIES ||--o{ GROUPS : "має"
    GROUPS ||--o{ SCHEDULE : "постійні пари"
    GROUPS ||--o{ SCHEDULE_OVERRIDE : "разові зміни"
    GROUPS ||--o{ CURRICULUMS : "навантаження"
    TEACHERS ||--o{ CURRICULUMS : "веде"
    SUBJECTS ||--o{ CURRICULUMS : "предмет"
    TEACHERS ||--o{ TEACHER_CONSTRAINTS : "недоступність"
    ACADEMIC_TERMS ||--o{ CURRICULUMS : "семестр"
    SCHEDULE_VERSIONS ||--o{ SCHEDULE : "версія"
    SCHEDULE_DRAFTS ||--o{ SCHEDULE_SLOTS : "результат генерації"
    CURRICULUMS ||--o{ SCHEDULE_SLOTS : "розміщення"
    SCHEDULE_PUBLICATIONS ||--o{ SCHEDULE_PUBLICATION_SNAPSHOTS : "знімок"
    GROUPS ||--o{ CLASSROOM_GROUP_BINDINGS : "курс Classroom"
    GROUPS ||--o{ GROUP_STUDENTS : "склад"

    SCHEDULE {
        int group_id
        int teacher_id
        int second_teacher_id
        int subject_id
        int day_of_week
        int lesson_number
        string week_type "numerator | denominator | both"
        string stream_id
        date effective_from
        date effective_until
    }
    CURRICULUMS {
        int group_id
        int subject_id
        int teacher_id
        int pairs_per_2_weeks
        bool is_stream
        bool is_fixed
        int strict_day
        int strict_lesson
        string require_week
        bool allow_multiple_per_day
    }
    SCHEDULE_SLOTS {
        int draft_id
        int curriculum_id
        int day_of_week
        int lesson_number
        string week_type
        bool is_locked
    }
```

Групи таблиць:

- **Довідники:** `faculties`, `groups`, `teachers`, `subjects`, `entity_aliases`.
- **Розклад:** `schedule_versions`, `schedule`, `schedule_override`, `dated_edits`, `bell_schedule`, `schedule_periods`, `schedule_period_slots`, `schedule_events`, `lesson_occurrence_notes`, `lesson_note_revisions`.
- **Планування й генерація:** `academic_terms`, `term_course_schedules`, `curriculums`, `teacher_constraints`, `schedule_drafts`, `schedule_slots`.
- **Імпорт і публікації:** `imported_schedule_changes`, `schedule_publications`, `schedule_publication_snapshots`.
- **Classroom:** `group_students`, `classroom_group_bindings`, `classroom_credentials`, `classroom_task_briefs`.
- **Службові:** `users`, `token_blocklist`, `settings`, `feedback`, `push_devices`.

## 5. Кешування та PWA

Кешування працює на чотирьох рівнях:

1. **Ревізії в пам'яті (`services/cache_rev.py`).** Після кожного успішного коміту лічильник `global_rev`, `group_rev[group_id]` або `any_rev` зростає. ETag відповіді складається з ревізії, варіанта доступу і 60-секундного часового кошика, щоб обмежити застарівання між процесами.
2. **HTTP.** `/api/schedule/today` і `/api/schedule/week` повертають `ETag` і `Last-Modified`. На збіг `If-None-Match` сервер відповідає `304` без тіла. Анонімні відповіді мають `Cache-Control: public, max-age=0, s-maxage=15, stale-while-revalidate=300`, а відповіді з обліковими даними — `private, max-age=0, must-revalidate`.
3. **Service Worker** (`next.config.mjs`). Персональні маршрути `/api/schedule*`, `/api/classroom`, `/api/auth` тощо йдуть стратегією `NetworkOnly`: тільки застосунок знає, яку офлайн-копію показати. Довідники `/api/groups` і `/api/teachers` кешуються `StaleWhileRevalidate` на добу. Без мережі сторінки відкриваються через `/~offline`.
4. **ISR Next.js** для SEO-сторінок груп, викладачів і карти сайту.

## 6. Фонові процеси

Фонові цикли запускаються в `lifespan` (`main.py`) або в `app/worker.py`.

| Цикл | Модуль | Розклад |
|---|---|---|
| Автоімпорт `kre.dp.ua` | `services/importer/worker.py` | Перший запуск через 45 с після старту, далі за `AUTO_IMPORT_INTERVAL_MINUTES` (типово 30) |
| Синхронізація Classroom | `services/classroom/worker.py` | Адаптивний інтервал за київським часом: будні 08:30–16:00 кожні 10 хв, 16:00–21:30 — 35 хв, 21:30–23:30 — 60 хв, вихідні 10:00–20:00 — 90 хв, уночі сон до ранку. Між групами пауза 3 с |
| Web Push | `services/push.py` | Нагадування за 5/10/15/30 хв до пари, про зміни на 7 днів уперед і про завдання на сьогодні з 09:00 |

Під час старту `lifespan` також архівує завислі чернетки імпорту старші за 12 годин, переводить чернетки `GENERATING` у `TIMEOUT` і вирівнює послідовності PostgreSQL.

## 7. Безпека

- **Персонал.** JWT access + refresh (`core/security.py`). Refresh-токен лежить у `httpOnly` cookie. Кожен токен має `jti`, відкликані потрапляють у `token_blocklist`. Поле `session_version` дає змогу відкликати всі сесії одразу (`POST /api/auth/revoke-all`). Паролі хешує Argon2 (`pwdlib`).
- **Ролі.** `admin`, `editor`, `viewer`. Редактор бачить і змінює лише дозволені йому групи (`users.allowed_groups`).
- **Студенти.** Підписаний JWT `classroom_session` (30 днів) після входу через Google. Приймаються лише акаунти дозволених доменів (`CLASSROOM_ALLOWED_DOMAINS`, типово `kre.dp.ua`).
- **Викладачі.** PIN-код викладача (`X-Teacher-Pin`) відкриває захищені посилання на онлайн-пари. Старий шаблонний PIN свідомо не приймається.
- **Захищені дані розкладу.** Без доступу гість отримує пару з `has_protected_link: true`, а посилання на Meet/Zoom вирізано з нотатки й кабінету.
- **Шифрування.** Refresh-токени Google зберігаються зашифрованими Fernet із підтримкою ротації ключів (`MultiFernet`, `CLASSROOM_FERNET_OLD_KEYS`).
- **Обмеження частоти.** SlowAPI з визначенням IP, що не довіряє підробленому `X-Forwarded-For`. Ліміти наведено в [API.md](API.md).
- **Заголовки.** `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Cache-Control: private, no-store` для приватних маршрутів, CSP `frame-ancestors 'self'` на фронтенді.
- **Продакшн-перевірки.** Застосунок не стартує з типовим `JWT_SECRET_KEY`. Swagger (`/docs`) у продакшні вимкнено, якщо не задано `ENABLE_DOCS=true`.

## 8. Ключові архітектурні рішення

| Рішення | Чому так |
|---|---|
| Розклад як проєкція «шаблон + заміни», а не таблиця за датами | Зміна шаблону одразу діє на весь семестр, а разова заміна не ламає шаблон. Імпорт і ручні правки не конфліктують |
| CP-SAT замість евристик | Жорсткі правила (накладки, шаблон дня, виховна година) гарантовано виконуються, а якість оптимізується зваженими штрафами |
| Солвер обмежено двома воркерами й 350 МБ | На Heroku з 512 МБ пам'яті 6–8 воркерів дублюють модель і спричиняють помилку R15 (перевищення пам'яті) |
| Пояснення недопустимості через літерали-припущення | Адміністратор бачить, які саме налаштування суперечать одне одному, а не лише статус `INFEASIBLE` |
| Імпорт пише чернетку з публікацією та відкатом | Помилка парсера на сайті коледжу не потрапляє в розклад студентів без перевірки |
| ETag на ревізіях у пам'яті | Повторні запити PWA коштують `304` без звернення до бази |
| Один процес uvicorn | Ревізії кешу й семафор солвера живуть у пам'яті процесу. Для кількох процесів ETag має 60-секундний кошик |
