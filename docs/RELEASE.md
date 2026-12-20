# Чек-лист релізу і відкату

Продакшн: фронтенд — Vercel (`rozklad-dfkr.pp.ua`), бекенд — Heroku (деплой із job `deploy-heroku`
у `CI Verification` після злиття в `main`), база — Neon (PostgreSQL).

## Перед злиттям у `main`

1. CI у PR зелений: `Backend`, `Frontend`, `Load smoke`, `Secret scan` (і `E2E`, якщо є).
2. Vercel Preview для PR відкривається; вибір групи, тиждень, день, офлайн-сторінка працюють.
3. Якщо є міграція: вона лише додає (нові таблиці/колонки з default, індекси `CONCURRENTLY` за потреби).
   Видалення колонок — окремим релізом після того, як код перестав їх читати.
4. Нові змінні оточення вже задані на Heroku/Vercel.
5. Зроблено резервну копію бази перед ризиковими міграціями: `python backend/scripts/db_backup.py --dir <тека>`
   (або гілка/point-in-time restore у Neon).
6. Реліз не в розпал пар (будні 08:30–15:30), якщо зміна торкається розкладу чи входу.

## Після злиття

1. Дочекатися `deploy-heroku` (крок `Verify public site…` має бути зеленим).
2. Vercel Production: статус `Ready`.
3. Перевірити вручну: `https://rozklad-dfkr.pp.ua/group/<код>` показує розклад; вхід в адмінку працює.
4. Перші 15 хвилин дивитися `heroku logs --tail --ps web` на 5xx і `TimeoutError`.

## Відкат

| Що зламалося | Як відкотити | Час |
|---|---|---|
| Фронтенд | Vercel → Deployments → попередній Production → **Promote to Production** (або `vercel rollback`) | ~1 хв |
| Бекенд (код) | `heroku releases -a <app>` → `heroku rollback vNN -a <app>` | ~1 хв |
| Бекенд (міграція) | Спершу відкотити код. Потім, лише якщо міграція несумісна: `alembic downgrade -1` з тим самим `DATABASE_URL` | залежить |
| Дані | Neon → Branches → Restore (point-in-time) або відновлення з `db_backup.py` | 5–15 хв |

Після відкату: `git revert <merge-commit>` у `main` через PR, щоб наступний деплой не повернув поломку.

## Безпека

- Секрет потрапив у код чи журнал → **спершу ротація** (Neon, Heroku config vars, Google OAuth, JWT),
  потім видалення з коду. Історія git публічна, видалення з неї саме по собі не допомагає.
- Ротація `JWT_SECRET_KEY` завершує всі сесії адмінів. Це нормально.
