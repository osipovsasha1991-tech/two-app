# TWO 3.1 — итоговый автономный отчёт

**Дата:** 2026-12-11. **Статус:** NOT READY. Кодовая реализация достигла локального кандидата, но внешние интеграции и обязательные пользовательские сценарии не подтверждены.

## Краткий отчёт владельцу

За этот этап подготовлены системные Web Push subscriptions/queue/outbox, миграция 0918, worker endpoint, тесты, feature matrix и ручной чек-лист для двух iPhone. Локальные тесты и проверки типов/стиля/сборки проходят. Перейти к staging acceptance пока нельзя: очередь 0912–0918 не применялась и не проверялась на фактической схеме, отсутствуют браузерные и физические мобильные проверки, планировщик доставки Push не настроен, а сборка Node.js 22/Linux не подтверждена. Следующий шаг владельца — отдельный read-only staging preflight; миграции запускать только после его результата и отдельного разрешения.

## Выполнено в этой сессии

- Завершена локальная реализация Web Push: новая зависимость `web-push`, additive migration 0918, encrypted subscriptions, neutral payload, уникальный delivery tag, owner/worker RLS, queue/outbox, lease + `SKIP LOCKED`, retry/backoff, invalid subscription cleanup и bearer endpoint.
- Подписка и user queue создаются одной атомарной SQL-командой. При выходе клиент пробует удалить только свою подписку на этом устройстве.
- Исправлен текст интерфейса о push, добавлен explicit Node runtime и primary button variant.
- Обновлены декларация настроек уведомлений, типы без `any` и тесты после переноса SQL в `notification-data`/worker.
- Созданы feature matrix, iPhone acceptance, release candidate и этот отчёт.
- Обновлён migration synchronization test: отдельно сравнивается snapshot 0917 и учитывается следующий блок schema 0918.

## Результаты команд

- `npm.cmd test`: PASS — 227 тестов, 224 пройдены, 0 упало, 3 opt-in integration/API smoke пропущены.
- `npx.cmd tsc --noEmit`: PASS.
- `npm.cmd run lint`: PASS.
- `npm.cmd run build`: PASS на Windows / Node.js 26.14.0 / Next.js 16.5.0; созданы 29 статических страниц.
- `git diff --check`: PASS, ошибок whitespace нет. Git показал только предупреждения о будущей нормализации LF/CRLF в четырёх изменённых файлах.
- Build вывел `Couldn't load fs` / `Couldn't load zlib` при сборе page data, но завершился успешно. Причина этих сообщений отдельно не подтверждена; считать их неразобранным пунктом до проверки целевой Linux/Node.js 22 сборки.
- В отрицательном тесте повреждённого HEIC `libheif` выводит техническое сообщение в stderr; тест успешно отклоняет файл.
- Next.js сообщил, что загрузил `.env.local` во время сборки. Файл не открывался вручную, содержимое и значения не выводились.

## Тесты, пропущенные намеренно

| Проверка | Статус | Причина | Как запустить позднее |
| --- | --- | --- | --- |
| API smoke | SKIPPED | Нет отдельного локального test app | `TWO_ENABLE_API_SMOKE_TESTS=1` с изолированным `TWO_TEST_APP_URL`, затем `npm.cmd test` |
| PostgreSQL migration/RLS integration | SKIPPED | Не подключались к внешней/производственной БД и не заданы разрешённые disposable test параметры | В отдельной disposable БД задать `TWO_ENABLE_PG_INTEGRATION_TESTS=1`, `TWO_TEST_DB_*`, `TWO_TEST_DB_DISPOSABLE=1`; `npm.cmd run test:integration:postgres` |
| Timeweb S3 integration | SKIPPED | Реальный S3 не использован; запрещено менять объекты/ресурсы | Отдельный приватный test bucket + `TWO_ENABLE_S3_INTEGRATION_TESTS=1`, `TWO_TEST_S3_*`; `npm.cmd run test:integration:s3` |
| Browser E2E / computed styles | SKIPPED | Playwright/browser acceptance не настроены; UI живых пользователей не запускался | Настроить одноразовый isolated staging app и browser, потом выполнить matrix/checklist |
| iPhone/iOS/Android | SKIPPED | Требуются физические устройства | `TWO_3_1_IPHONE_ACCEPTANCE.md` |
| SMTP/Web Push provider | SKIPPED | Ни одного сообщения реальным или тестовым адресам не отправляли | Только после отдельного owner approval в Mailtrap/тестовых push подписках |
| Linux Node 22 HEIC/build | SKIPPED | Локальная Windows среда на Node 26 | Выполнить Linux Node 22 job в staging после изоляции окружения |

## Миграции и данные

Новые файлы: 0912, 0913, 0914, 0915, 0916, 0917, 0918. Порядок и краткий риск приведены в `TWO_3_1_RELEASE_CANDIDATE.md`. Ни одна миграция, SQL или schema apply не запускались. Новые миграции статически проверяются; их применение и compatibility по фактическим строкам требует staging-интеграции.

## Визуальная проверка

Тесты AST/CSS проверяют primary variant, белый цвет зелёных действий, системные светлую/тёмную темы и профильные вкладки. Computed styles, screenshot regression, размеры всех экранов, VoiceOver и motion на устройствах не проверялись. Ручных скриншотов нет.

## Инфраструктурные границы

- PostgreSQL, S3, SMTP, Timeweb, DNS, production, staging and deployment не использовались.
- `.env.local` не открывался вручную; Next.js автоматически загрузил его для build (по сообщению CLI). Содержимое и значения не выводились. Реальные пользовательские данные не читались.
- Push/merge/deployment и Git commit не выполнялись.
- Build/start команды не запускают миграции автоматически; миграции остаются отдельным manual runner.
- Ветка `codex/two-3-1`, последний локальный commit `26ead0fbeee199f85836968c3de89c8e8f25987c`. Рабочее дерево остаётся незакоммиченным: 53 tracked-файла изменены и 50 новых файлов не отслеживаются Git. `git diff --stat` для tracked diff: 3,834 insertions, 646 deletions; untracked-файлы в эту статистику не входят. Проверка имён путей в status не нашла `.env.local`, `Pass/`, backup или private-key файлов. Состояние не очищалось и не сбрасывалось.

### Изменённые области и новые артефакты

- PostgreSQL: `database/schema.sql`, миграции `2026120912`–`2026120918`, `scripts/check-schema.mjs`, `scripts/staging-db-core.mjs`.
- Web Push и уведомления: `src/lib/notification-{data,push-core,time-core,worker}.*`, `src/lib/notification-core.*`, `src/lib/db-context-core.mjs`, `src/app/api/notifications/*`, `src/app/api/internal/notification-delivery/route.ts`, `src/app/space/notification-center.tsx`, `src/app/space/page.tsx`, `public/sw.js`.
- Функциональные модули/API: календарь, коллекция, поездки, финансы, воспоминания/фотографии, профили, auth/setup/join, главная и API пар; среди новых файлов — `src/app/space/{collection,finance,trips}-workspace.tsx` и соответствующие API каталоги.
- Проверки: новые тесты календаря, коллекции, дизайна, главной, воспоминаний, уведомлений/push и финансов/поездок; обновлены security, RLS, staging, PWA, integration и workflow suites; добавлены synthetic fixtures.
- Окружение/документация: `package.json`, `package-lock.json`, `.env.example`, `README.md`, `docs/operations.md`, `docs/notifications.md`; созданы `TWO_3_1_AUDIT.md`, `TWO_3_1_FEATURE_MATRIX.md`, `TWO_3_1_IPHONE_ACCEPTANCE.md`, `TWO_3_1_OVERNIGHT_{PLAN,LOG,REPORT}.md`, `TWO_3_1_PROGRESS.md`, `TWO_3_1_RELEASE_CANDIDATE.md`, `TWO_3_1_RESUME.md`.

## Невыполнено и блокирует acceptance

1. Не проверены 0912–0918 на disposable/staging PostgreSQL; 0914 и 0917 выполняют metadata backfill, 0917 также меняет ограничения размера, поэтому перед применением надо получить staging schema/data preflight.
2. Не выполнены реальные двухучастниковые и две-пары сценарии на staging, в том числе RLS, расходы, приватные фотографии и совместное редактирование.
3. Для старых фото нет batch thumbnail backfill инструмента. Существующие фото без thumbnail продолжают использовать full-size endpoint.
4. Web Push needs periodic scheduler and real provider test; значимые действия партнёра пока не создают уведомления. Не активировать ключи до проверки расписания и тестовых подписок.
5. Не проверена официальная среда Node 22/Linux для `sharp`/`libheif`; локальные HEIC тесты — Windows Node 26.
6. Не прошли физические PWA проверки и browser E2E. Визуальная приемка по computed styles и screenshot отсутствует.
7. Отдельные чат/статистика не найдены в коде; подтвердить у владельца, входят ли они в согласованный продуктовый объём.

**Следующий безопасный шаг:** пройти полный локальный регрессионный suite, затем получить отдельное разрешение на read-only staging preflight; после подтверждения соответствия целевой БД — отдельное разрешение на применение миграций только через staging runner. Затем запускать тестовые интеграционные сценарии и физическую приёмку.
