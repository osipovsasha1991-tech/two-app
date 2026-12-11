# TWO 3.1 — журнал автономной подготовки

## Начальная точка — 2026-12-10

- Ветка `codex/two-3-1`; HEAD `26ead0fbeee199f85836968c3de89c8e8f25987c` (`Separate immutable staging baseline from current schema`). Рабочее дерево содержит многочисленные незакоммиченные изменения и новые файлы из предыдущих принятых этапов; их состав предварительно сохранён через `git status --short --branch`.
- В текущем коде уже есть миграции `2026120912`–`2026120917`, уведомления `2026120911`, `notification-core.mjs`, notification center/API и `public/sw.js`.
- `TWO_3_1_AUDIT.md`, `TWO_3_1_PROGRESS.md`, `TWO_3_PROGRESS.md`, README и operations/staging документация изучаются как источники требований. Автоматический `Playwright` пакет/конфигурация в рабочей папке не обнаружены.
- Последний подтверждённый локальный прогон до этой задачи: 211 тестов прошло, 0 упало, 3 opt-in внешних сценария пропущено; TypeScript, lint, build и `git diff --check` прошли. Build содержит нефатальные сообщения image decoder `Couldn't load fs` / `Couldn't load zlib`.
- Проверка в рамках этого блока не подключалась к PostgreSQL, S3, SMTP, Timeweb или production. `.env.local` не читался намеренно. Node.js в текущей локальной среде — `v26.14.0`, поэтому тесты Node 22 ещё не подтверждены.

### Начальные риски / точка продолжения

- Этап A ещё не завершён: наличие центра уведомлений не подтверждает системную доставку, push subscriptions, VAPID, retries или надёжный фоновой worker.
- Требуется сначала описать фактическое состояние очереди и текущую реализацию уведомлений, затем закрывать доступные локальные пробелы.
- В staging-приложении исторически была проблема DNS для `stage.only-two.ru`; DNS не менять.

## Продолжение — 2026-12-11

### Уведомления и Web Push

- Добавлены `web-push`, миграция 0918, encrypted multi-device subscriptions, forced-RLS queue/outbox, bearer worker endpoint, `SKIP LOCKED` leases, retry/backoff, invalid endpoint cleanup, timezone/quiet-hour schedule и нейтральное push-сообщение.
- Подписка и постановка user в очередь теперь одна атомарная SQL-команда; выход удаляет только текущую device subscription best-effort. Разные напоминания используют стабильные opaque notification tags; событие/дата не попадают в payload.
- Тесты были устаревшими после перемещения SQL в repository/worker. Они синхронизированы; также исправлены design variant и migration snapshot boundary.
- Targeted suites прошли: notifications/push, staging config, design system, memories/HEIC, PWA. TypeScript и ESLint прошли после исправлений.
- Не проверялись scheduler, реальный Web Push, SMTP, S3, PostgreSQL, Timeweb или два устройства. Significant partner action notifications не реализованы.

### Этапы B–J

- Созданы `TWO_3_1_FEATURE_MATRIX.md`, `TWO_3_1_RELEASE_CANDIDATE.md`, `TWO_3_1_IPHONE_ACCEPTANCE.md`, `TWO_3_1_OVERNIGHT_REPORT.md`.
- Актуализированы travel/finance/notifications строки аудита; миграционная очередь теперь 0912–0918.
- Пропуски: batch thumbnail backfill, browser E2E/computed style, Linux Node 22 HEIC, actual PostgreSQL/S3/SMTP/Push tests, iPhone 15/16, notification scheduler, partner activity notifications.
- Завершённый локальный прогон: `npm.cmd test` — 227 (224 pass, 0 fail, 3 skipped); TypeScript, lint, build и `git diff --check` — PASS. Build прошёл на Windows/Node 26.14.0 и сообщил нефатальные `Couldn't load fs` / `Couldn't load zlib`, причина отдельно не установлена.
- Working tree: ветка `codex/two-3-1`; 53 tracked modified, 50 untracked; commit/push не выполнялись. По именам путей не обнаружено `.env.local`, `Pass/`, резервных копий или приватных ключей.
- Следующий шаг: read-only staging preflight и отдельное решение владельца перед staging migration; после этого интеграционные API/PostgreSQL/S3/SMTP/Push сценарии, Linux Node.js 22 build и физическая acceptance. Оставить NOT READY до прохождения этих критериев.
