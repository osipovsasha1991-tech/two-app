# TWO 3.1 — Release Candidate report

**Исторический срез:** этот документ отражает ранний staging-oriented review. Решение владельца позже заменило staging acceptance прямым production-readiness процессом; актуальный статус и команды приведены в [`TWO_3_1_PRODUCTION_READINESS.md`](TWO_3_1_PRODUCTION_READINESS.md). Это не означает, что production readiness подтверждена.

## Срез проекта

- Продукт: TWO 3.1; `package.json` пока сообщает `0.1.0`.
- Рабочая ветка: `codex/two-3-1`.
- Последний локальный коммит на момент проверки: `26ead0fbeee199f85836968c3de89c8e8f25987c` (`Separate immutable staging baseline from current schema`). Нового коммита не создано.
- Рабочая копия содержит множество существующих незакоммиченных изменений из продуктовых итераций. Они сохранены; не использовались reset/clean/checkout. `.env.local` не открывался вручную; Next build загрузил его автоматически (сообщение CLI), значения не выводились.
- Runtime Timeweb ожидается на Node.js 22; локальная среда — Windows/Node.js 26.14.0, поэтому Linux Node 22 ещё не подтверждён.

## Реализовано или подготовлено в текущей рабочей копии

- Текущий набор продуктовых модулей: авторизация, пространство пары, профиль, главная, календарь и повторы, воспоминания/приватные фото, коллекция, поездки, совместные финансы, центр уведомлений.
- Системные Web Push: добровольная подписка нескольких устройств, VAPID, шифрование секретов подписки при хранении, owner/worker RLS, tokenized leases, `SKIP LOCKED`, backoff/cleanup недействительных endpoints, нейтральное сообщение и переход к `/space`.
- Отписка удаляет только устройство пользователя; выход дополнительно пробует удалить подписку текущего устройства. Тестовый транспорт не отправляет сообщения.
- `public/sw.js` кэширует только публичные статические ресурсы и offline fallback, не сохраняет API/навигации/персональные ответы. Обновление требует действия пользователя.
- Локальная матрица функций и ручной двух-iPhone чек-лист подготовлены в `TWO_3_1_FEATURE_MATRIX.md` и `TWO_3_1_IPHONE_ACCEPTANCE.md`.
- HEIC/HEIF fixtures подтверждают декодирование и перепаковку для Windows/Node 26: базовый HEIC, generic HEIF, orientation 6, тест 48 MP, обрезанный файл, дата съёмки и удаление GPS metadata. Это не подтверждает Linux Node 22.

## Новые миграции очереди

| Версия | Назначение | Данные/риски |
| --- | --- | --- |
| `2026120912_calendar_occurrence_overrides.sql` | JSONB override одного экземпляра серии, объектное ограничение | Additive, существующие null tombstones сохраняют значение |
| `2026120913_couple_cover_photo.sql` | Обложка пары и FK фото того же couple | Additive, при удалении фото ссылка очищается |
| `2026120914_collection_modules.sql` | Списки покупок/задач, привычки, связи и перенос legacy entries к спискам | Имеет `INSERT`/`UPDATE` backfill существующих записей; удалений нет |
| `2026120915_trips.sql` | Структурированные поездки, маршрут, бронирования, вещи и scoped ссылки | Новые таблицы/ограничения; legacy travel entries лениво связываются API |
| `2026120916_shared_finances.sql` | Категории, расходы, доли, переводы, бюджеты и проверки участников | Новые таблицы/функции/ограничения; финансовая арифметика — fixed-scale |
| `2026120917_memories_privacy_media.sql` | Личные/общие фото и альбомы, join links, upload metadata, thumbnails и storage cleanup | Metadata backfill `owner_user_id`; transaction-local RLS disable/enable; меняет проверку `byte_size`. Нужны данные о размере старых строк перед применением |
| `2026120918_notification_web_push.sql` | Тихие часы, часовой пояс, подписки, пользовательская очередь и delivery outbox с RLS | Additive, без запуска в этом задании |
| `2026120919_photo_album_legacy_write_compat.sql` | Синхронизирует старые записи `couple_photos.album_id` с таблицей связей альбомов 3.1, чтобы старый бинарник не терял альбомные связи | Меняется только join-связь при последующем INSERT/UPDATE фото; photo rows и объекты не удаляются; отдельная аддитивная миграция |

`database/schema.sql` содержит накопительную reference schema. Frozen baseline не менялся. Статические миграционные/RLS assertions запускались, но SQL не выполнялся. Реальную применимость к состоянию тестовой базы нужно проверить через штатный staging runner после отдельного решения владельца.

## Новые необязательные переменные Web Push

| Переменная | Обязательность | Назначение |
| --- | --- | --- |
| `WEB_PUSH_VAPID_PUBLIC_KEY` | Все вместе optional | Публичный VAPID key, можно отдавать только клиенту |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | Все вместе optional, секрет | Серверная подпись Web Push |
| `WEB_PUSH_CONTACT` | Все вместе optional | HTTPS или mailto контакт VAPID |
| `NOTIFICATION_WORKER_SECRET` | Все вместе optional, секрет | Bearer для exact worker POST path |
| `NOTIFICATION_SUBSCRIPTION_SECRET` | Все вместе optional, секрет | 32-byte base64url HKDF root для AES-GCM и endpoint HMAC |

В staging группа проходит строгую валидацию и должна быть полностью задана либо полностью отсутствовать. Push остаётся выключенным при отсутствии группы. Не включать worker secret или production push keys в постоянные настройки до настройки/проверки scheduler и внешней доставки.

## Переменные окружения

### Runtime Production

- Уже читаемые приложением: `APP_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `STORAGE_CLEANUP_SECRET`, необязательная `TRUST_PROXY_IP_HEADER`.
- Новые optional для Web Push: пять переменных в таблице выше. Секреты и реальные значения здесь не указаны.
- `APP_URL` production должен быть canonical HTTPS origin; PostgreSQL CA-файл должен присутствовать в образе/конфигурации согласно `src/lib/db.ts`.
- Не включать staging env, тестовые роли, Mailtrap, staging bucket или одноразовые migration flags.

### Runtime Staging

- Общие: `TWO_DEPLOYMENT_ENV=staging`, `APP_URL=https://stage.only-two.ru`, `STAGING_ACCESS_USER`, `STAGING_ACCESS_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_NAME=two_stage`, `DB_USER=two_stage_runtime`, `DB_PASSWORD`, `STAGING_DB_CA_FILE=certs/timeweb-staging-root.crt`.
- S3: `STAGING_S3_ENDPOINT`, `STAGING_S3_REGION`, `STAGING_S3_BUCKET`, `STAGING_S3_ACCESS_KEY_ID`, `STAGING_S3_SECRET_ACCESS_KEY`; приложение фиксирует endpoint/region/bucket на staging ресурсы.
- SMTP sandbox: `STAGING_SMTP_HOST`, `STAGING_SMTP_PORT`, `STAGING_SMTP_USER`, `STAGING_SMTP_PASSWORD`, `STAGING_SMTP_SANDBOX=1`, `STAGING_SMTP_ALLOWED_RECIPIENTS`. Wildcard допустим только с кодовой проверкой `sandbox.smtp.mailtrap.io` и sandbox flag.
- Cleanup: `STORAGE_CLEANUP_SECRET`. Web Push группа — только после owner decision и staging scheduler.
- `STAGING_DB_*` цели/роли/CA и одноразовые operation flags относятся к operator scripts, не к приложению. Административные и migrator credentials не хранить в runtime env.

### Одноразовые проверки и миграции

- PostgreSQL integration test использует только отдельные `TWO_TEST_DB_*`, `TWO_TEST_DB_DISPOSABLE=1`, точный allowlist и opt-in `TWO_ENABLE_PG_INTEGRATION_TESTS=1`.
- S3 integration test использует только `TWO_TEST_S3_*` и `TWO_ENABLE_S3_INTEGRATION_TESTS=1`.
- API smoke: `TWO_ENABLE_API_SMOKE_TESTS=1`, отдельный `TWO_TEST_APP_URL`.
- Staging operator flows требуют собственных временных подтверждений; не задавать их в runtime.
- Production migration allow flags никогда не хранить в приложении и не запускать автоматически.

## Результаты проверок

Финальный локальный прогон: `npm.cmd test` — 227 тестов (224 pass, 0 fail, 3 skipped); `npx.cmd tsc --noEmit`, `npm.cmd run lint`, `npm.cmd run build`, `git diff --check` — PASS. Build прошёл на Windows/Node 26.14.0; он сообщил `Couldn't load fs` / `Couldn't load zlib` при сборе page data, после чего успешно создал 29 статических страниц. Причина сообщений отдельно не подтверждена, Linux/Node 22 не проверен. Пропущенные opt-in проверки не считаются успешными. Подробности и причины пропусков: `TWO_3_1_OVERNIGHT_REPORT.md`.

До завершения локальных проверок не публиковать эту копию. До acceptance на отдельном staging не использовать формулировку READY FOR STAGING. Production readiness не заявляется.

## Timeweb: безопасная последовательность тестового выпуска

1. В отдельном staging app проверить только ветку `codex/two-3-1` после подготовки отдельной проверенной ветки/коммита владельцем; не переключать production application.
2. Node.js 22, build `npm ci && npm run build`, start `npm run start`, порт `process.env.PORT`/3000 согласно платформе, health `GET /api/health`.
3. До запуска app убедиться, что заданы только staging runtime переменные и в образ попал staging CA. Сравнить тестовые DB/S3 цели с Production denylist.
4. С отдельной консоли приложения/runner выполнить read-only preflight, затем после отдельного разрешения — `npm run db:staging:migrate`; применить только через штатный runner, не `schema apply`.
5. Выполнить `npm run db:staging:schema` и `npm run db:staging:rls`; остановиться на любой ошибке.
6. Запустить одноразовые проверки API/DB/S3 только с test credentials и test resources; письма остаются в sandbox.
7. Scheduler Web Push настраивать отдельно только после подтверждения тарифной возможности Timeweb, наличия приватного тестового ключа и отсутствия production-подписок. Endpoint: `POST /api/internal/notification-delivery`, bearer из защищённого secret store; не передавать секрет URL/query и не печатать его в журнал.
8. Пройти ручную проверку на двух тестовых аккаунтах и чек-лист iPhone. DNS/Timeweb из этого процесса не изменялись.

## Production и rollback

Production migration/deploy в этой задаче запрещены. Перед будущим production update нужны отдельное решение владельца, проверенное состояние/резервное восстановление БД и остановка пользовательского трафика на время включения новых RLS/фото политик, если это покажет согласованный runbook.

Откат к старому приложению не откатывает схему. Большинство 0912–0916 являются аддитивными, но новые записи после выпуска могут быть непонятны старой UI. Миграция 0917 переносит album membership в join table и добавляет privacy semantics; после использования этих функций возврат старого бинарника может скрыть новые связи/настройки. Не выполнять down migration автоматически. Решение о восстановлении БД/совместимом forward fix принимает владелец после оценки окна и новых записей.

## Оставшиеся блокеры

- Scheduler Timeweb и Web Push delivery не подтверждены; значимые действия партнёра представлены только внутренними уведомлениями в центре уведомлений.
- Browser E2E не настроен и пропускается; интеграционные PostgreSQL/S3/API тесты в этом запуске не выполнялись.
- Не проверены реальные миграции 0912–0918 на чистой тестовой базе и существующих данных.
- Не запущены реальные регистрации/письма, S3 lifecycle, две независимые пары, загрузка HEIC на Linux Node 22 и ручная PWA acceptance на iPhone 15/16.
- Batch thumbnail backfill для старых фотографий не подготовлен и не запускался.
- Нет измерений мобильной производительности/визуальных computed styles.
