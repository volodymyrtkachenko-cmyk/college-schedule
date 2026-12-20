# Довідник API

> Стан гілки `main` на 20 грудня 2026 року. Усі приклади містять вигадані дані: групи `ДЕМО-11`, викладачі «Тестовий Т.Т.», адреси `example.org`. Реальні токени, PIN-коди та персональні дані сюди не потрапляють.

Повна інтерактивна схема OpenAPI доступна локально за адресою `http://localhost:8000/docs`. У продакшні Swagger вимкнено (`ENABLE_DOCS=false`).

## Зміст

1. [Загальні правила](#1-загальні-правила)
2. [Автентифікація і ролі](#2-автентифікація-і-ролі)
3. [Помилки та коди відповідей](#3-помилки-та-коди-відповідей)
4. [Публічний розклад](#4-публічний-розклад)
5. [Довідники](#5-довідники)
6. [Налаштування, дзвінки, PIN викладача](#6-налаштування-дзвінки-pin-викладача)
7. [Генератор і чернетки](#7-генератор-і-чернетки)
8. [Редагування розкладу](#8-редагування-розкладу)
9. [Імпорт з kre.dp.ua](#9-імпорт-з-kredpua)
10. [Google Classroom](#10-google-classroom)
11. [Web Push](#11-web-push)
12. [Службові ендпоінти](#12-службові-ендпоінти)
13. [Повний перелік ендпоінтів](#13-повний-перелік-ендпоінтів)

---

## 1. Загальні правила

| Правило | Значення |
|---|---|
| Базова адреса | `NEXT_PUBLIC_API_URL` фронтенду. Локально `http://localhost:8000` |
| Префікс | Усі маршрути починаються з `/api` |
| Формат | JSON, UTF-8. Дати в ISO 8601 (`2026-12-21`), час пар рядком `"09:00-10:20"` |
| Часовий пояс | `Europe/Kyiv` для «сьогодні», поточної пари й дедлайнів |
| Стиснення | GZip для відповідей від 500 байтів |
| CORS | Дозволені `https://rozklad-dfkr.pp.ua`, `https://www.rozklad-dfkr.pp.ua`, у розробці ще `http://localhost:3000` |
| Дні тижня | `day_of_week`: 1 = понеділок … 5 = п'ятниця |
| Тип тижня | `week_type`: `numerator` (чисельник), `denominator` (знаменник), `both` (щотижня) |
| Номер пари | `lesson_number`: 1–4 (стандартно), більші номери можливі в шаблоні дзвінків |

## 2. Автентифікація і ролі

API розрізняє чотири види доступу.

| Хто | Як передається | Що відкриває |
|---|---|---|
| Гість | нічого | Публічний розклад без онлайн-посилань і без захищених нотаток |
| Студент | `X-Classroom-Session: <JWT>` після входу через Google | Посилання й нотатки своєї групи, завдання та оцінки Classroom |
| Викладач | `X-Teacher-Pin: <PIN>` | Посилання на онлайн-пари у власному розкладі |
| Персонал | `Authorization: Bearer <access_token>` | Адмінка відповідно до ролі |

Ролі персоналу:

| Роль | Права |
|---|---|
| `admin` | Усе, зокрема користувачі, семестр, PIN, імпорт, версії, аліаси |
| `editor` | Розклад, генератор, навантаження, обмеження, довідники. Лише для груп зі свого списку `allowed_groups` |
| `viewer` | Перегляд адмінки без змін |

### Вхід персоналу

```http
POST /api/auth/login
Content-Type: application/json

{ "username": "demo-editor", "password": "********" }
```

```json
{
  "access_token": "eyJhbGciOi...",
  "refresh_token": "eyJhbGciOi...",
  "token_type": "bearer",
  "user": {
    "id": 7,
    "username": "demo-editor",
    "email": null,
    "name": "Демо редактор",
    "role": "editor",
    "is_active": true,
    "allowed_groups": [12, 13]
  }
}
```

Refresh-токен також ставиться в `httpOnly` cookie `college_schedule_refresh` (60 днів). Строк access-токена задає `ACCESS_TOKEN_EXPIRE_MINUTES`.

| Ендпоінт | Що робить |
|---|---|
| `POST /api/auth/refresh` | Нові токени за refresh з cookie або з тіла `{ "refresh_token": "..." }`. У продакшні перевіряється заголовок `Origin` |
| `GET /api/auth/me` | Поточний користувач |
| `POST /api/auth/logout` | Заносить refresh- і access-токен у `token_blocklist` і стирає cookie |
| `POST /api/auth/revoke-all` | Збільшує `session_version`, тож усі сесії користувача стають недійсними |

## 3. Помилки та коди відповідей

Помилки мають формат FastAPI: поле `detail` з текстом українською.

```json
{ "detail": "Недостатньо прав" }
```

Помилка валідації (422) повертає `detail` списком:

```json
{
  "detail": [
    { "type": "less_than_equal", "loc": ["query", "day_of_week"],
      "msg": "Input should be less than or equal to 7", "input": "9" }
  ]
}
```

Перевищення ліміту SlowAPI (429):

```json
{ "error": "Rate limit exceeded: 5 per 1 minute" }
```

| Код | Коли трапляється | Приклад `detail` |
|---|---|---|
| `200` | Успіх | — |
| `201` | Створено ресурс (групу, пару, версію, подію) | — |
| `202` | Генерацію запущено у фоні | — |
| `204` | Видалено, тіла немає | — |
| `304` | `If-None-Match` збігся з поточним `ETag` | — |
| `400` | Неможливий запит до бізнес-логіки | «Неможливо скласти розклад за заданими вимогами: …», «Немає навантаження для генерації.» |
| `401` | Немає або прострочений токен | «Потрібна авторизація», «Термін дії сеансу завершився. Увійдіть знову.», «Сесія відкликана. Будь ласка, увійдіть знову.» |
| `403` | Роль або група не дозволені | «Недостатньо прав», «Ви не маєте доступу до зміни розкладу цієї групи», «Недозволене джерело запиту» |
| `404` | Запис не знайдено | «Чернетку розкладу не знайдено» |
| `409` | Конфлікт стану | «Чернетка була змінена (очікувалась ревізія 3, але зараз 4)…», «Переміщення створює накладку для групи або викладача», «Зафіксовану пару не можна переміщати» |
| `413` | Завелике тіло `/api/ping` (понад 128 байтів) | «Завеликий запит» |
| `422` | Невалідні параметри або тіло | Список помилок Pydantic |
| `429` | Перевищено ліміт частоти | `{"error": "Rate limit exceeded: …"}` |
| `500` | Необроблена помилка | «Внутрішня помилка сервера» (деталі лише в логах) |

Ліміти частоти (за IP):

| Ендпоінт | Ліміт |
|---|---|
| `POST /api/auth/login` | 5 / хв |
| `POST /api/auth/refresh` | 20 / хв |
| `POST /api/settings/verify-teacher-pin` | 10 / хв |
| `POST /api/generator` | 6 / хв |
| `POST /api/classroom/sync`, `/disconnect` | 20 / хв |
| `/api/classroom/user-submissions` | 30 / хв |
| `POST /api/classroom/client-state` | 60 / хв |
| `POST /api/push/subscribe`, `/unsubscribe` | 15 / хв |
| `POST /api/push/test` | 3 / хв |
| `POST /api/classroom/clear-all-data` | 5 / хв |
| `POST /api/admin/import/cron` | 3 / год |

## 4. Публічний розклад

### `GET /api/schedule/week`

Розклад на тиждень (5 днів, Пн–Пт) для групи або викладача.

| Параметр | Тип | Опис |
|---|---|---|
| `group_id` | int | Група |
| `teacher_id` | int | Викладач (якщо `group_id` не задано) |
| `target_date` | date | Будь-яка дата тижня. Типово сьогодні |
| `include_cancelled` | bool | Показати скасовані пари. Типово `false` |

Заголовки відповіді: слабкий `ETag` (ревізія групи + варіант доступу), `Last-Modified`, `Cache-Control`, `Vary`. Для гостя тиждень поза горизонтом публікації або до початку семестру повертається з порожніми днями.

```http
GET /api/schedule/week?group_id=12&target_date=2026-12-21
If-None-Match: <ETag з попередньої відповіді>
```

```json
[
  {
    "date": "2026-12-21",
    "week_type": "numerator",
    "learning_mode": "offline",
    "learning_mode_override": null,
    "is_shortened_day": false,
    "period_info": null,
    "lessons": [
      {
        "id": 501,
        "day_of_week": 1,
        "lesson_number": 1,
        "time": "09:00-10:20",
        "subject": "Дискретна математика",
        "subject_name": "Дискретна математика",
        "subject_id": 40,
        "teacher": "Тестовий Т.Т.",
        "teacher_name": "Тестовий Т.Т.",
        "teacher_id": 9,
        "second_teacher_id": null,
        "room": "214",
        "week_type": "both",
        "is_relevant_this_week": true,
        "is_replacement": false,
        "is_cancelled": false,
        "group_id": 12,
        "group_name": "ДЕМО-11",
        "note": null,
        "is_online": false,
        "has_protected_link": false
      }
    ]
  }
]
```

Поля пари, які варто знати:

| Поле | Значення |
|---|---|
| `is_replacement` | Пара з разової заміни, а не з шаблону |
| `is_cancelled` | Пару скасовано (видно з `include_cancelled=true`) |
| `moved_to_date`, `moved_to_lesson` | Пару перенесено |
| `event_type`, `event_title` | Подія замість пари (наприклад, екскурсія) |
| `is_online` | У нотатці або кабінеті знайдено посилання на Meet/Zoom |
| `has_protected_link` | Посилання є, але приховане від поточного користувача |
| `teacher_room`, `second_teacher_room` | Окремі кабінети для двох підгруп |
| `stream_id` | Потокова пара кількох груп |

### `GET /api/schedule/today`

Те саме для одного дня. У вихідні повертає найближчий понеділок. Параметри: `group_id`, `teacher_id`, `include_cancelled`. Відповідь — один об'єкт `ScheduleResponse`.

### `GET /api/schedule`

Розклад на день за `day_of_week` (1–7) або `target_date`. Не має ETag і не кешується публічно (`private, no-cache`).

### `GET /api/schedule/now`

Що йде в коледжі просто зараз.

```json
{
  "timestamp": "2026-12-21T10:05:12+02:00",
  "week_type": "numerator",
  "current_lesson_number": 1,
  "is_break": false,
  "is_outside_hours": false,
  "active_classes": [
    { "lesson_number": 1, "group": "ДЕМО-11", "teacher": "Тестовий Т.Т.",
      "room": "214", "subject": "Дискретна математика" }
  ]
}
```

### `GET /api/events`

Події (екскурсії, заходи) з фільтрами `group_id`, `teacher_id`, `from_date`, `to_date`.

### `GET /api/statistics`, `GET /api/educational-process`

Вичитані години за семестр (`group_id` або `teacher_id`) і матриця графіка освітнього процесу.

## 5. Довідники

Публічні списки повертають лише активні записи, відсортовані за назвою, з ETag і кешем у пам'яті до зміни ревізії.

| Ендпоінт | Відповідь |
|---|---|
| `GET /api/faculties` | `[{ "id", "name", "is_active", "short_name" }]` |
| `GET /api/groups` | `[{ "id", "name", "is_active", "faculty_id", "curator_id", "year_of_admission", "course" }]` |
| `GET /api/teachers` | `[{ "id", "name", "is_active", "full_name", "email", "room" }]` |
| `GET /api/subjects` | `[{ "id", "name", "is_active", "short_name" }]` |
| `GET /api/teacher-subjects` | Пари «викладач — предмет» |
| `GET /api/atlas` | Дані для сторінки «Атлас» |

Керування (ролі `admin`, `editor`):

```http
POST /api/admin/groups
Authorization: Bearer <access_token>
Content-Type: application/json

{ "name": "ДЕМО-11", "faculty_id": 2, "curator_id": 9, "year_of_admission": 2026 }
```

```json
{ "id": 120, "name": "ДЕМО-11", "is_active": true, "faculty_id": 2,
  "curator_id": 9, "year_of_admission": 2026, "course": 1 }
```

```http
POST /api/admin/teachers

{ "name": "Тестовий Т.Т.", "full_name": "Тестовий Тест Тестович",
  "email": "teacher@example.org", "room": "214" }
```

Аналогічно `PATCH` і `DELETE` для `/api/admin/{faculties|groups|teachers|subjects}/{entity_id}`. Обмеження довжини: назва групи до 100 символів, викладача й предмета до 255, `year_of_admission` більше 1900.

Аліаси (лише `admin`) зіставляють назву з сайту коледжу з наявним записом:

```http
POST /api/aliases

{ "entity_type": "teacher", "parsed_name": "Тестовий Т. Т.", "actual_id": 9 }
```

## 6. Налаштування, дзвінки, PIN викладача

### `GET /api/settings/bells`

```json
{
  "standard": [
    { "lesson_number": 1, "start_time": "09:00", "end_time": "10:20",
      "duration_minutes": 80, "break_after_minutes": 20, "is_optional": false }
  ],
  "shortened": [
    { "lesson_number": 1, "start_time": "09:00", "end_time": "09:50",
      "duration_minutes": 50, "break_after_minutes": 10, "is_optional": false }
  ],
  "today_date": "2026-12-21",
  "is_shortened_today": false,
  "today_reason": null,
  "upcoming_shortened_days": []
}
```

### `POST /api/settings/verify-teacher-pin`

```json
{ "pin": "******" }
```

```json
{ "valid": true }
```

Порівняння виконується за сталий час (`secrets.compare_digest`). Якщо PIN не налаштовано, відповідь завжди `false`.

Інші публічні налаштування: `GET /api/settings/semester-start`, `/semester-dates`, `/learning-mode`, `/shortened-days`. Змінювати їх може `admin` через `PUT`.

## 7. Генератор і чернетки

### `POST /api/generator` → `202 Accepted`

Ролі `admin`, `editor`. Редактор генерує лише свої групи.

| Параметр | Де | Опис |
|---|---|---|
| `term_id` | query | Семестр. Типово активний |
| `max_time_seconds` | body | 30–3600. У продакшні щонайменше 300 |
| `optimization_time_seconds` | body | 0–1800. У продакшні щонайменше 180 |
| `hint_mode` | body | `previous` (стартувати з попередньої чернетки) або `fresh` |
| `priorities` | body | Рівні 0–4 для кожного м'якого критерію (див. [CP-SAT.md](CP-SAT.md)) |

```http
POST /api/generator?term_id=3
Authorization: Bearer <access_token>
Content-Type: application/json

{ "hint_mode": "fresh", "priorities": { "teacher_windows": 3, "late_start": 2 } }
```

```json
{
  "id": 88,
  "name": "Генерація від 21.12 10:15",
  "draft_type": "generated",
  "status": "GENERATING",
  "revision": 1,
  "created_at": "2026-12-21T08:15:02Z",
  "generation": {
    "status": "GENERATING",
    "phase": "validating",
    "progress_percent": 5,
    "elapsed_seconds": 0.0,
    "hints_used": 0,
    "solutions_found": 0
  }
}
```

Якщо генерація вже йде, повертається поточна чернетка зі статусом `GENERATING`. Якщо `precheck` знайшов гарантовану неможливість, відповідь `400` з переліком причин.

### Опитування прогресу: `GET /api/drafts/{id}`

Фронтенд опитує цей ендпоінт кожні 750 мс. Поле `generation.phase` проходить `validating` → `feasibility` → `optimizing` → `saving` → `completed` (або `failed`).

Успіх:

```json
{
  "id": 88,
  "status": "DRAFT",
  "revision": 1,
  "generation": {
    "status": "OPTIMAL",
    "phase": "completed",
    "progress_percent": 100,
    "objective": 1250.0,
    "elapsed_seconds": 212.4,
    "quality": {
      "quality_score": 92,
      "symmetry_percent": 96,
      "first_lesson_start_percent": 88,
      "teacher_windows": [],
      "late_starts": [],
      "soft_constraint_violations": [],
      "room_conflicts": []
    }
  }
}
```

Конфлікт обмежень:

```json
{
  "id": 89,
  "status": "INFEASIBLE",
  "generation": {
    "status": "INFEASIBLE",
    "phase": "failed",
    "diagnostics": [
      "Жорсткі обмеження не дозволяють побудувати допустимий розклад.",
      "Ці обмеження разом не можуть виконатися одночасно (послабте хоча б одне):",
      "• закріплення дня/пари для «Фізика» групи ДЕМО-11 (навантаження #301)",
      "• жорсткі недоступні слоти викладача «Тестовий Т.Т.»"
    ]
  }
}
```

Інші статуси: `TIMEOUT` (за ліміт часу не знайдено ні розкладу, ні доказу неможливості), `MODEL_INVALID`, `FAILED` (виняток під час генерації).

### Робота з чернеткою

| Ендпоінт | Що робить |
|---|---|
| `GET /api/drafts` | Список чернеток |
| `GET /api/drafts/{id}/slots` | Розміщені пари |
| `GET /api/drafts/{id}/preview` | Попередній перегляд публікації з попередженнями і `fingerprint` |
| `PATCH /api/drafts/slots/{slot_id}` | Перемістити пару. `409`, якщо виникає накладка |
| `PATCH /api/drafts/slots/{slot_id}/lock` | Зафіксувати пару: наступна генерація її не зрушить |
| `POST /api/drafts/slots/swap` | Поміняти дві пари місцями |
| `DELETE /api/drafts/{id}` | Видалити. `409` для опублікованої чернетки |

### `POST /api/drafts/{id}/publish`

| Параметр | Обов'язковий | Опис |
|---|---|---|
| `expected_revision` | так | Захист від одночасного редагування. Не збігся — `409` |
| `target_version_id` | ні | Версія розкладу, куди публікувати |
| `mode` | ні | `all`, `substitutions_only`, `explicit_only` |
| `fingerprint` | ні | Відбиток з `preview`. Якщо розклад змінився після перегляду — `409` |
| `force` | ні | Публікація, попри попередження |

## 8. Редагування розкладу

| Група | Ендпоінти | Ролі |
|---|---|---|
| Постійний шаблон | `/api/schedule/template` (`GET`, `POST /lesson`, `PATCH`/`DELETE /lesson/{id}`, `POST /copy`, `/move`, `/swap`, `/day-action`) | `admin`, `editor` |
| Разові зміни за датою | `/api/schedule/dated/{cancel,restore,replace,remove-replacement,move,copy,swap,batch}` | `admin`, `editor` |
| Пари (старий API) | `POST /api/schedule`, `PATCH`/`DELETE /api/schedule/{id}`, `POST /api/schedule/bulk-curator` | `admin`, `editor` |
| Нотатки до занять | `PUT`/`DELETE /api/lesson-notes/{group_id}/{date}/{lesson}`, `GET …/history` | `admin`, `editor` |
| Історія ручних змін | `GET /api/health/edits`, `POST /api/health/edits/{operation}/restore` | `admin` |
| Версії | `/api/schedule-versions` (створення, зміна, очищення, клонування) | `admin` |
| Публікації | `GET /api/schedule-versions/publications`, `…/{id}/changes`, `POST …/{id}/revert` | `admin`, `editor` |

Приклад скасування пари на дату:

```http
POST /api/schedule/dated/cancel
Authorization: Bearer <access_token>

{ "group_id": 12, "date": "2026-12-22", "lesson_number": 2 }
```

## 9. Імпорт з kre.dp.ua

| Ендпоінт | Що робить |
|---|---|
| `POST /api/admin/import` | Запустити імпорт вручну |
| `GET /api/admin/import/status` | Стан останнього імпорту |
| `GET`/`PUT /api/admin/import/settings` | Увімкнення автоімпорту та інтервал |
| `POST /api/admin/import/cron` | Запуск зовнішнім планувальником із заголовком `X-Cron-Key` (порівнюється з `IMPORT_CRON_SECRET`). Без ключа — `401` |
| `PATCH /api/drafts/{id}/import-changes` | Правка змін у чернетці імпорту перед публікацією |
| `POST /api/schedule-versions/publications/{id}/revert` | Відкат публікації |
| `GET /api/schedule-versions/publications/{id}/changes` | Перелік змін публікації |

## 10. Google Classroom

### `POST /api/classroom/sync`

Перше підключення передає код OAuth, повторні синхронізації — `session_token`.

```json
{ "code": "4/0Ab…", "group_id": 12, "week_start": "2026-12-21" }
```

```json
{
  "group_id": 12,
  "group_name": "ДЕМО-11",
  "course_name": "ДЕМО-11 Дискретна математика",
  "last_synced_at": "2026-12-21T08:20:00+00:00",
  "session_token": "eyJhbGciOi...",
  "needs_relink": false,
  "google_user_id": "100000000000000000000"
}
```

Акаунт поза дозволеним доменом отримує `403`. Refresh-токен Google не повертається клієнту і зберігається зашифрованим.

| Ендпоінт | Що робить |
|---|---|
| `GET`/`POST /api/classroom/user-submissions` | Завдання, статуси здачі й оцінки поточного студента |
| `POST /api/classroom/client-state` | Синхронізація стану між пристроями (виконані, приховані завдання) |
| `POST /api/classroom/disconnect` | Від'єднати акаунт і відкликати токен у Google |
| `GET /api/classroom/status` | Чи налаштовано OAuth на сервері |
| `GET /api/classroom/groups/{group_id}/status` | Чи має поточний запит доступ до групи |
| `GET /api/classroom/groups/{id}/students`, `POST …/students/bulk`, `DELETE …/students/{sid}` | Склад групи (`admin`, `editor`) |
| `POST /api/classroom/groups/{id}/sync-now` | Примусова синхронізація групи (`admin`, `editor`) |
| `GET /api/classroom/credentials/diagnostics` | Діагностика підключень (`admin`) |

## 11. Web Push

```http
GET /api/push/key
```

```json
{ "publicKey": "BExample…" }
```

```http
POST /api/push/subscribe
Content-Type: application/json

{
  "token": "<64 hex-символи, ідентифікатор пристрою>",
  "subscription": {
    "endpoint": "https://push.example.org/send/abc",
    "keys": { "auth": "<22 символи base64url>", "p256dh": "<87 символів base64url>" }
  },
  "kind": "group",
  "target": 12,
  "preferences": { "changes": true, "minutes": 10, "evening": false, "deadlines": ["2026-12-23"] }
}
```

```json
{ "ok": true }
```

`minutes` приймає 0, 5, 10, 15 або 30. `deadlines` — до 60 дат. Без `VAPID_PRIVATE_KEY` підписка вимкнена, решта API працює.

## 12. Службові ендпоінти

| Ендпоінт | Доступ | Відповідь |
|---|---|---|
| `GET /api/health` | публічний | `{ "status": "ok" }` |
| `GET /api/health/system` | `admin` | Метрики запитів, стан push, Classroom, останнього імпорту |
| `GET /api/metrics` | `admin` | Системні метрики процесу |
| `GET`/`POST /api/ping` | публічний | Лічильник присутності за `X-Session-Id`. Тіло до 128 байтів |

## 13. Повний перелік ендпоінтів

Таблицю згенеровано з декораторів роутерів у `backend/app/routers/` (158 унікальних пар «метод + шлях»). Колонка «Доступ» показує роль або інший механізм перевірки та ліміт частоти.

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` / `POST` | `/api/ping` | публічний |

#### `admin_import`

| Метод | Шлях | Доступ |
|---|---|---|
| `POST` | `/api/admin/import` | admin |
| `GET` | `/api/admin/import/status` | admin, editor |
| `GET` | `/api/admin/import/settings` | admin |
| `PUT` | `/api/admin/import/settings` | admin |
| `POST` | `/api/admin/import/notification/dismiss` | admin, editor |
| `POST` | `/api/admin/import/cron` | заголовок `X-Cron-Key` · ліміт 3/год |
| `POST` | `/api/admin/sync-permanent-schedule` | admin |
| `POST` | `/api/admin/migrate-from-neon` | admin |

#### `aliases`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/aliases` | admin |
| `POST` | `/api/aliases` | admin |
| `POST` | `/api/aliases/bulk` | admin |
| `DELETE` | `/api/aliases/{alias_id}` | admin |

#### `auth`

| Метод | Шлях | Доступ |
|---|---|---|
| `POST` | `/api/auth/login` | публічний · ліміт 5/хв |
| `POST` | `/api/auth/refresh` | публічний · ліміт 20/хв |
| `GET` | `/api/auth/me` | будь-який вхід |
| `POST` | `/api/auth/logout` | публічний |
| `POST` | `/api/auth/revoke-all` | будь-який вхід |

#### `curriculums`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/curriculums` | admin |
| `POST` | `/api/curriculums` | admin |
| `POST` | `/api/curriculums/deduplicate` | admin |
| `PATCH` | `/api/curriculums/{id}` | admin |
| `DELETE` | `/api/curriculums/{id}` | admin |

#### `directory`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/faculties` | публічний |
| `GET` | `/api/groups` | публічний |
| `GET` | `/api/teachers` | публічний |
| `GET` | `/api/subjects` | публічний |
| `GET` | `/api/teacher-subjects` | публічний |
| `GET` | `/api/atlas` | публічний |
| `POST` | `/api/admin/faculties` | admin, editor |
| `PATCH` | `/api/admin/faculties/{entity_id}` | admin, editor |
| `DELETE` | `/api/admin/faculties/{entity_id}` | admin, editor |
| `POST` | `/api/admin/groups` | admin, editor |
| `PATCH` | `/api/admin/groups/{entity_id}` | admin, editor |
| `DELETE` | `/api/admin/groups/{entity_id}` | admin, editor |
| `POST` | `/api/admin/teachers` | admin, editor |
| `PATCH` | `/api/admin/teachers/{entity_id}` | admin, editor |
| `DELETE` | `/api/admin/teachers/{entity_id}` | admin, editor |
| `POST` | `/api/admin/subjects` | admin, editor |
| `PATCH` | `/api/admin/subjects/{entity_id}` | admin, editor |
| `DELETE` | `/api/admin/subjects/{entity_id}` | admin, editor |
| `GET` | `/api/admin/faculties` | admin, editor |
| `GET` | `/api/admin/groups` | admin, editor |
| `GET` | `/api/admin/teachers` | admin, editor |
| `GET` | `/api/admin/subjects` | admin, editor |
| `GET` | `/api/metrics` | admin |

#### `drafts`

| Метод | Шлях | Доступ |
|---|---|---|
| `PATCH` | `/api/drafts/{id}/import-changes` | admin, editor |
| `GET` | `/api/drafts` | admin, editor |
| `GET` | `/api/drafts/{id}` | admin, editor |
| `GET` | `/api/drafts/{id}/preview` | admin, editor |
| `DELETE` | `/api/drafts/{id}` | admin, editor |
| `GET` | `/api/drafts/{id}/substitutions` | admin, editor |
| `GET` | `/api/drafts/{id}/slots` | admin, editor |
| `PATCH` | `/api/drafts/slots/{slot_id}` | admin, editor |
| `PATCH` | `/api/drafts/slots/{slot_id}/lock` | admin, editor |
| `POST` | `/api/drafts/slots/swap` | admin, editor |
| `POST` | `/api/drafts/{id}/publish` | admin, editor |

#### `educational_process`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/educational-process` | публічний |

#### `events`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/events` | публічний |
| `POST` | `/api/events` | admin, editor |
| `PATCH` | `/api/events/{event_id}` | admin, editor |
| `DELETE` | `/api/events/{event_id}` | admin, editor |

#### `generator`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/generator/settings` | admin, editor |
| `PUT` | `/api/generator/settings` | admin |
| `POST` | `/api/generator` | admin, editor · ліміт 6/хв |

#### `health`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/health` | публічний |
| `GET` | `/api/health/ip` | admin |
| `GET` | `/api/health/system` | admin |
| `GET` | `/api/health/edits` | admin |
| `POST` | `/api/health/edits/{operation}/restore` | admin |

#### `lesson_notes`

| Метод | Шлях | Доступ |
|---|---|---|
| `PUT` | `/api/lesson-notes/{group_id}/{note_date}/{lesson_number}` | admin, editor |
| `DELETE` | `/api/lesson-notes/{group_id}/{note_date}/{lesson_number}` | admin, editor |
| `GET` | `/api/lesson-notes/{group_id}/{note_date}/{lesson_number}/history` | admin, editor |

#### `push`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/push/key` | публічний |
| `POST` | `/api/push/subscribe` | публічний · ліміт 15/хв |
| `POST` | `/api/push/unsubscribe` | публічний · ліміт 15/хв |
| `POST` | `/api/push/test` | публічний · ліміт 3/хв |

#### `schedule`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/schedule` | публічний |
| `GET` | `/api/schedule/today` | публічний |
| `GET` | `/api/schedule/week` | публічний |
| `POST` | `/api/schedule` | admin, editor |
| `PATCH` | `/api/schedule/{lesson_id}` | admin, editor |
| `DELETE` | `/api/schedule/{lesson_id}` | admin, editor |
| `POST` | `/api/schedule/bulk-curator` | admin |

#### `schedule_dated`

| Метод | Шлях | Доступ |
|---|---|---|
| `POST` | `/api/schedule/dated/cancel` | admin, editor |
| `POST` | `/api/schedule/dated/restore` | admin, editor |
| `POST` | `/api/schedule/dated/replace` | admin, editor |
| `POST` | `/api/schedule/dated/remove-replacement` | admin, editor |
| `POST` | `/api/schedule/dated/move` | admin, editor |
| `POST` | `/api/schedule/dated/copy` | admin, editor |
| `POST` | `/api/schedule/dated/swap` | admin, editor |
| `POST` | `/api/schedule/dated/batch` | admin, editor |

#### `schedule_now`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/schedule/now` | публічний |

#### `schedule_periods`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/calendar-periods` | admin |
| `POST` | `/api/calendar-periods` | admin |
| `PUT` | `/api/calendar-periods/{period_id}` | admin |
| `DELETE` | `/api/calendar-periods/{period_id}` | admin |

#### `schedule_template`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/schedule/template` | admin, editor |
| `POST` | `/api/schedule/template/lesson` | admin, editor |
| `PATCH` | `/api/schedule/template/lesson/{lesson_id}` | admin, editor |
| `DELETE` | `/api/schedule/template/lesson/{lesson_id}` | admin, editor |
| `POST` | `/api/schedule/template/copy` | admin, editor |
| `POST` | `/api/schedule/template/move` | admin, editor |
| `POST` | `/api/schedule/template/swap` | admin, editor |
| `POST` | `/api/schedule/template/day-action` | admin, editor |

#### `schedule_versions`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/schedule-versions` | admin, editor |
| `POST` | `/api/schedule-versions` | admin |
| `PATCH` | `/api/schedule-versions/{version_id}` | admin |
| `DELETE` | `/api/schedule-versions/{version_id}` | admin |
| `POST` | `/api/schedule-versions/{version_id}/clear-schedule` | admin |
| `POST` | `/api/schedule-versions/{version_id}/clone-from/{source_version_id}` | admin |
| `POST` | `/api/schedule-versions/publications/{publication_id}/revert` | admin, editor |
| `GET` | `/api/schedule-versions/publications` | admin, editor |
| `GET` | `/api/schedule-versions/publications/{publication_id}/changes` | admin, editor |

#### `settings`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/settings/semester-start` | публічний |
| `PUT` | `/api/settings/semester-start` | admin |
| `GET` | `/api/settings/learning-mode` | публічний |
| `PUT` | `/api/settings/learning-mode` | admin |
| `GET` | `/api/settings/semester-dates` | публічний |
| `PUT` | `/api/settings/semester-dates` | admin |
| `POST` | `/api/settings/verify-teacher-pin` | публічний · ліміт 10/хв |
| `GET` | `/api/settings/teacher-pin` | admin |
| `PUT` | `/api/settings/teacher-pin` | admin |
| `GET` | `/api/settings/bells` | публічний |
| `GET` | `/api/settings/shortened-days` | публічний |
| `POST` | `/api/settings/shortened-days` | admin |
| `DELETE` | `/api/settings/shortened-days/{date_str}` | admin |
| `POST` | `/api/settings/shortened-days/toggle` | admin |

#### `statistics`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/statistics` | публічний |

#### `teacher_constraints`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/teacher-constraints` | admin |
| `POST` | `/api/teacher-constraints` | admin |
| `PATCH` | `/api/teacher-constraints/{id}` | admin |
| `DELETE` | `/api/teacher-constraints/{id}` | admin |

#### `terms`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/terms` | публічний |
| `GET` | `/api/terms/active` | публічний |
| `GET` | `/api/terms/calculate` | публічний |
| `GET` | `/api/terms/{id}` | публічний |
| `POST` | `/api/terms` | admin |
| `PUT` | `/api/terms/{id}` | admin |
| `POST` | `/api/terms/{id}/clone` | admin |

#### `users`

| Метод | Шлях | Доступ |
|---|---|---|
| `GET` | `/api/admin/users` | admin |
| `POST` | `/api/admin/users` | admin |
| `PATCH` | `/api/admin/users/{user_id}` | admin |
| `DELETE` | `/api/admin/users/{user_id}` | admin |

#### `classroom/accounts`

| Метод | Шлях | Доступ |
|---|---|---|
| `DELETE` | `/api/classroom/credentials/{cred_id}` | admin, editor |
| `GET` | `/api/classroom/groups/{group_id}/students` | admin, editor |
| `POST` | `/api/classroom/groups/{group_id}/sync-now` | admin, editor |
| `POST` | `/api/classroom/groups/{group_id}/students/bulk` | admin, editor |
| `DELETE` | `/api/classroom/groups/{group_id}/students/{student_id}` | admin, editor |

#### `classroom/diagnostics`

| Метод | Шлях | Доступ |
|---|---|---|
| `POST` | `/api/classroom/clear-all-data` | секрет `wipe_secret` · ліміт 5/хв |
| `GET` | `/api/classroom/status` | публічний |
| `GET` | `/api/classroom/groups/{group_id}/status` | публічний |
| `GET` | `/api/classroom/credentials/diagnostics` | admin |

#### `classroom/sync`

| Метод | Шлях | Доступ |
|---|---|---|
| `POST` | `/api/classroom/sync` | код OAuth або сесія Classroom · ліміт 20/хв |
| `POST` | `/api/classroom/disconnect` | сесія Classroom · ліміт 20/хв |
| `POST` | `/api/classroom/user-submissions` | сесія Classroom · ліміт 30/хв |
| `GET` | `/api/classroom/user-submissions` | сесія Classroom · ліміт 30/хв |
| `POST` | `/api/classroom/client-state` | сесія Classroom · ліміт 60/хв |
| `POST` | `/api/classroom/sync-all` | заголовок `X-Cron-Key` |
