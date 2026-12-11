# TWO 3.1 — Direct production readiness

**Рабочая ветка:** `codex/two-3-1`
**Проверка кода:** 2026-12-11
**Статус:** NOT READY — разрешены только локальные проверки и подготовка процедуры; реальное production preflight ещё не выполнено.

## Решение владельца

Владелец выбрал прямое обновление `only-two.ru`, пропуск staging и отказ от создания новой резервной копии. Поэтому резервное копирование не является шагом этой инструкции. Это осознанный риск: транзакция защищает отдельную миграцию от частичного применения, но не обеспечивает откат уже завершённых предыдущих миграций. Возврат старого бинарного кода также не откатывает схему. Если у провайдера нет пригодного PITR, восстановление утраченных данных после ошибки не гарантировано.

Production DB, S3, SMTP и Timeweb в этой работе не использовались. Нельзя считать локальные проверки подтверждением фактического состояния production.

## Read-only review миграций 0912–0919

Runner сортирует SQL-файлы по имени. В известной production базе зарегистрирована версия `2026120911_notifications.sql`; при отсутствии более поздних файлов ожидаемый список к применению — следующие семь миграций:

| Версия | Изменение | Влияние на существующие данные |
| --- | --- | --- |
| `2026120912_calendar_occurrence_overrides.sql` | Добавляет nullable JSONB override к существующим исключениям повторяющихся событий и проверку типа `object`. | Старые строки сохраняют `override = NULL`; это по-прежнему означает удалённый экземпляр. Строки не удаляются и не переписываются. |
| `2026120913_couple_cover_photo.sql` | Добавляет nullable `couples.cover_photo_id` и составной FK, связывающий обложку только с фото той же пары. | Существующие пары получают `NULL`. При последующем удалении фото PostgreSQL обнуляет только ссылку обложки. |
| `2026120914_collection_modules.sql` | Добавляет таблицы списков покупок/задач и отметок привычек, nullable list ID к `couple_entries`, FK, индексы и RLS. Создаёт списки из сохранённых `details.listName` и назначает старым покупкам/задачам их list ID. | Существующие записи и `details` сохраняются. Операции backfill — INSERT новых списков и UPDATE только новых ссылочных столбцов. Некорректная категория или имя списка из одних пробелов может остановить транзакцию; новый preflight проверяет эти случаи. Старое ограничение категории заменяется расширенным. |
| `2026120915_trips.sql` | Добавляет таблицу поездок, itinerary, бронирования, packing items, nullable `trip_id` к связанным таблицам, ограничения, индексы и RLS. | Старые строки не удаляются и не изменяются этой миграцией; новые FK-столбцы nullable. |
| `2026120916_shared_finances.sql` | Добавляет категории, расходы, доли, переводы и бюджеты, проверочные триггеры, индексы и RLS/FORCE RLS. | Новые таблицы; существующие пользовательские записи этой миграцией не преобразуются и не удаляются. |
| `2026120917_memories_privacy_media.sql` | Добавляет видимость, владельца и thumbnail key; backfill owner из `created_by`; создаёт таблицы связей фото с альбомами/событиями; переносит прежние `album_id`/`calendar_event_id` в join-таблицы; устанавливает новые ограничения и RLS. | Фотографии и оригинальные S3-объекты не удаляются. Старые `album_id` остаются для совместимости и синхронизируются триггером при изменениях join-таблицы. Миграция заменяет ограничение `byte_size` на максимум 40 MiB; preflight блокирует значения вне диапазона и orphan-связи. Функция очистки истёкших pending-upload записей только определяется в SQL, но миграция её не вызывает. |
| `2026120918_notification_web_push.sql` | Добавляет часовой пояс и тихие часы настроек, ограничения, таблицы подписок, очереди и outbox, индексы и RLS/FORCE RLS. | Старые настройки получают `UTC` и `NULL` тихих часов через defaults. Пользователи, уведомления и фото не удаляются. Если соответствующие колонки уже существуют в частично изменённой схеме, preflight агрегатно проверит значения перед ограничениями. |
| `2026120919_photo_album_legacy_write_compat.sql` | Добавляет invoker-rights trigger, синхронизирующий будущие legacy-записи `couple_photos.album_id` с 3.1 join-таблицей `couple_album_photos`. | При изменении альбома удаляется только прежняя строка-связь и добавляется новая; запись фото и объект хранения остаются нетронутыми. `pg_trigger_depth()` предотвращает цикл с обратным 0917 trigger. Миграция не переписывает старые данные. |

### Транзакционность и продолжение после сбоя

`scripts/migrate.mjs` вызывает queue runner, который берёт общий PostgreSQL advisory lock одним client. Для каждой версии отдельно выполняются `BEGIN`, создание/проверка `schema_migrations`, SQL миграции, запись версии и `COMMIT` тем же client. Ошибка до commit вызывает `ROLLBACK`; запись версии не фиксируется. Очередь прекращается на первой ошибке. Ранее закоммиченные версии остаются применёнными, поэтому повторный запуск пропускает их по ledger и продолжает с первой незарегистрированной версии.

Локальная статическая проверка 0912–0919 не нашла отдельного `COMMIT`/`ROLLBACK`, `CREATE INDEX CONCURRENTLY`, `DROP TABLE` или `TRUNCATE`. В 0917 есть `DELETE` внутри тела `two_enqueue_expired_photo_uploads`; сама миграция эту функцию не вызывает. В 0919 `DELETE` ограничен строкой-связью конкретного фото в альбоме и выполняется только при будущем изменении этого фото; сами фото/пары/альбомы не удаляются. Повторный запуск runner и откат версии, завершившейся ошибкой, покрыты mock-тестами; это не доказывает применение на фактической production-схеме.

## Production preflight

Новая команда `npm run db:preflight:production` не загружает `.env.local`, принимает только отдельный одноразовый process flag, требует production `NODE_ENV`, canonical HTTPS `APP_URL`, точное совпадение DB host/port/name с утверждённой целью и `PRODUCTION_DB_TARGETS`, фиксирует `default_db` и отказывает при пересечении с non-production allowlist. До подключения проверяется guard. Подключение использует `certs/root.crt`, TLS `rejectUnauthorized: true`, одну сессию, короткие таймауты и одну транзакцию `BEGIN READ ONLY`, завершаемую `ROLLBACK`.

Preflight проверяет baseline 0911, существующие таблицы/столбцы, роль и CREATE/REFERENCES/ALTER-предпосылки, ledger и порядок, ключевые RLS/FORCE RLS объекты, конфликтные старые категории/имена списков/размеры фото/orphan-связи/лимит участников, потенциально несовместимую ссылку обложки и уже существующие ограничения настроек уведомлений. Выводит только агрегированные счётчики и номера миграций; email, идентификаторы, хост, пользователя и секреты не выводит. Если полный обход существующих пользователей невозможен, миграции блокируются.

Запускайте из корня production-приложения в консоли Timeweb. DNS впишите вручную из панели Timeweb; не копируйте IP вместо DNS при `verify-full`. Следующая команда не выводит DB credentials и не записывает одноразовые разрешения в постоянное окружение:

```sh
PRODUCTION_OPERATION_DB_HOST='<DNS production-кластера из панели Timeweb>' \
PRODUCTION_OPERATION_DB_PORT='5432' \
PRODUCTION_OPERATION_DB_NAME='default_db' \
ALLOW_PRODUCTION_READONLY_PREFLIGHT=1 \
npm run db:preflight:production
```

Продолжать можно только при exit code `0`, строке `FINAL: PREFLIGHT PASSED`, совпадении ожидаемого migration plan и отсутствии любых FAIL/conflict counts. Если скрипт печатает иной список версий или любой FAIL — не запускайте миграции; сохраните только безопасный вывод и остановитесь.

После миграций ту же команду используйте повторно как read-only post-check. Должны быть пустой список pending migrations и `Post-migration schema check: PASS`.

## Переменные окружения

Production должен сохранить собственные значения, уже заданные для приложения. Перед релизом владелец сверяет наличие и правильность этих имён в Timeweb, не переносит значения staging:

- PostgreSQL/URL/TLS: `APP_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `PRODUCTION_DB_TARGETS`; корневой CA `certs/root.crt`.
- SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`.
- Production object storage: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `STORAGE_CLEANUP_SECRET`.
- Web Push (optional until deliberately enabled): `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_CONTACT`, `NOTIFICATION_WORKER_SECRET`, `NOTIFICATION_SUBSCRIPTION_SECRET`.
- One-time migration target must already match exactly: `PRODUCTION_MIGRATIONS_DB_HOST`, `PRODUCTION_MIGRATIONS_DB_PORT`, `PRODUCTION_MIGRATIONS_DB_NAME`. Do not persist `ALLOW_PRODUCTION_MIGRATIONS`.

Не переносите staging DB users/passwords, `two_stage`, Mailtrap, `two-test-integration` или staging S3 credentials. Не помещайте VAPID private key, worker secrets или database password в `NEXT_PUBLIC_*`, Git, URL или shell arguments. При незапланированном Web Push оставьте VAPID/worker variables unset и не запускайте scheduler.

## Прямой порядок обновления (без staging и без новой резервной копии)

1. Владелец принимает риск отсутствия новой копии; приложение остаётся на текущей production-версии до управляемого переключения. Новая backup-команда в этом плане отсутствует.
2. Подготовить и опубликовать только проверенный commit `codex/two-3-1` после отдельного решения владельца о push. В этой работе push не выполняется.
3. В Timeweb переключить production start command на `npm run maintenance` и развернуть выбранный release commit. Health check для maintenance — `GET /api/health` с HTTP 204; остальные пути отвечают 503. Не переводить пользовательский трафик на Next.js до завершения миграций.
4. В консоли именно этого production-контейнера перейти в корень `web` и выполнить read-only preflight командой выше. Проверить, что фактическая цель — `default_db`, а список совпадает с 0912–0919 и никакие неожиданные версии не появились.
5. Только если preflight прошёл и версия списка сверена, выполнить в том же контейнере:

   ```sh
   ALLOW_PRODUCTION_MIGRATIONS=1 npm run db:migrate:production
   ```

   Флаг передаётся только одному процессу. Команда не принимает список SQL/имя файла; runner читает очередь из `database/migrations`.

6. Повторить read-only preflight. Требуются пустой pending list, полная отметка применённых миграций и `Post-migration schema check: PASS`.
7. Восстановить `npm run start` как runtime command и штатно развернуть/перезапустить приложение согласно Timeweb. Не запускать повторно migrations при старте.
8. Проверить только безопасные health/status сигналы: `curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' https://www.only-two.ru/api/health` (ожидается `204`), регистрацию/вход на принадлежащих владельцу тестовых аккаунтах, пары, существующие события/покупки/задачи/фото/альбомы и новые разделы. Не отправлять письма и push существующим пользователям.
9. Worker включать отдельно и только после задания production push secrets и настройки доверенного scheduler. Storage cleanup и notification delivery не стартуют автоматически от build/start.

Любая ошибка сборки, preflight, migration, post-check или health check — стоп-сигнал. Оставить приложение в maintenance, не запускать следующую версию приложения до выяснения состояния. Не запускать schema apply. После ошибки миграции текущая версия откатывается транзакцией; более ранние версии остаются в ledger. После выяснения и исправления выполнить повторный preflight и продолжить queue runner. Откат приложения к старому коммиту не является откатом схемы; при несовместимости нужен проверенный forward-fix. Без backup/PITR восстановление исходных данных не гарантировано.

## Результаты локальной проверки этого этапа

- Локальный коммит release candidate: `8de9716` (`Prepare TWO 3.1 production release candidate`), ветка `codex/two-3-1`; commit не отправлялся в remote.
- `npm.cmd test`: PASS — 241 тест, 238 прошли, 0 упали, 3 opt-in API/PostgreSQL/S3 integration теста пропущены. Synthetic corrupt-HEIF fixture ожидаемо пишет диагностическую строку декодера в stderr и проходит проверку отказа.
- `npx.cmd tsc --noEmit`: PASS; `npm.cmd run lint`: PASS; `git diff --check`: PASS (Git сообщил только о нормализации LF/CRLF в нескольких файлах).
- `npm.cmd run build`: PASS; `npm.cmd run build -- --webpack`: PASS; обе сборки сгенерировали 29 статических страниц. Для процесса сборки адреса БД/SMTP были заменены на loopback и фиктивные параметры, остальные production-секреты не выводились. Next CLI сообщил, что загрузил `.env.local`; файл не открывался вручную и значения не выводились.
- `next.config.ts` использует документированный `serverExternalPackages` для `libheif-js` и `exifr`. В обеих актуальных сборках прежние `Couldn't load fs` / `Couldn't load zlib` и `Critical dependency` предупреждения не повторились. Это проверка на Windows, а не подтверждение Linux Node.js 22.
- Production preflight script сам не запускался; подключений и SQL не было.
- PostgreSQL/S3/SMTP/Timeweb, миграции, deployment и реальные пользователи не использовались.
- Browser E2E/computed styles, реальный Web Push, физические iPhone/Android и Linux Node.js 22 в текущей сессии не подтверждены.

## Оставшиеся блокеры

- Нужен ручной production read-only preflight владельцем непосредственно перед migrations. Схема production фактически не проверялась в этой сессии.
- Локальный Node.js — Windows x64, 26.14.0; Linux Node.js 22 build и HEIC runtime не проверены.
- Нет настроенного Playwright/browser runner; computed styles проверены только исходными тестами, не браузером.
- Нужны пользовательские acceptance-сценарии на production тестовых аккаунтах после maintenance rollout, включая существующие данные и два iPhone. Реальные уведомления нельзя отправлять без проверки получателей и отдельного решения.
- Внутренние уведомления о недавнем создании общих событий, задач, поездок, фото и расходов реализованы; они не отправляются через Web Push. Пакетный dry-run/resumable backfill миниатюр не подготовлен и не запускался; фото без миниатюр продолжают отдаваться через существующий приватный fallback на оригинал.
- Устранение прежних build warnings проверено в двух локальных режимах сборки; целевая среда Linux/Node.js 22 всё ещё не проверена.
- Владелец решил не создавать новую резервную копию. Это исключено из обязательной последовательности, но после неудачной миграции восстановление исходного состояния без имеющейся копии/PITR не гарантировано; автоматический down migration не предусмотрен.

**Итог:** NOT READY. Пропуск staging и отказ от новой копии приняты владельцем; создание копии не является обязательным этапом. Production preflight и production-действия ещё не выполнялись. Следующий разрешённый инфраструктурный шаг — контролируемый read-only preflight непосредственно в production-консоли Timeweb.
