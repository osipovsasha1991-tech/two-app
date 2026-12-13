# TWO 3.3.2 — итоговый отчёт ручной приёмки

Дата: 13.12.2026

Ветка: `codex/two-3-3-2-travel`

## Итог

Локальная функциональная приёмка пройдена. Production-релиз не подтверждён: локальные проверки не устанавливают состояние production PostgreSQL и не разрешают ранее замеченную ошибку SQLSTATE `42501`.

## Исправления и причины

1. **Относительные даты уведомлений.** Текст «Сегодня / Завтра / Через N дн.» сохранялся в строке уведомления и устаревал после наступления новых суток; прежний расчёт также опирался на UTC-день. Текст теперь вычисляется при отображении из даты события и часового пояса пользователя, обновляется при фокусе, смене видимости страницы и периодически. Записи уведомлений ради этого не создаются и не меняются.
2. **Центр уведомлений.** Убрана внутренняя прокрутка списка внутри прокручиваемого диалога. Заголовок и закрытие остаются доступными, настройки отделены от списка. При открытии данные перечитываются, badge отражает непрочитанные записи; прочтение одной записи и всех записей проверено с повторным чтением после перезагрузки. HTTP 200 обработчика Push не считается подтверждением доставки: локальный push sink в этой проверке её не подтвердил.
3. **Календарь.** Внутренние коды категорий заменены русскими названиями. Для часового пояса показываются город и UTC-смещение, при этом в данных остаётся формат IANA. В форме события добавлены доступное закрытие и прокручиваемая область; поля даты и времени адаптированы для узкого экрана.
4. **Счётчики пары.** Раньше в профиле локально вычислялся возраст пространства TWO, а главная могла показывать продолжительность отношений — два разных понятия выглядели одним счётчиком. Оба значения теперь приходят из общего summary: отдельно время отношений (с датой начала и длительностью) и отдельно время использования TWO. Добавлены корректные русские формы «день / дня / дней».
5. **Маршрут и бронирования поездки.** Новая точка маршрута получает дату начала выбранной поездки вместо текущего дня; редактирование сохраняет выбранную дату. Поля дат/времени бронирования расположены без тесного соседства. Проверены создание, изменение и удаление точки маршрута, открытие PDF и скачивание с совпадением байтов.
6. **Регрессии мобильной приёмки.** Мобильные клики по нижней навигации в E2E выполняются touch-событиями. Тест ошибки фото прокручивает устойчивую карточку: при ошибке `<img>` заменяется заглушкой, поэтому прокрутка самого `<img>` ранее ждала уже удалённый элемент.

## Файлы

- API и интерфейс: `src/app/api/home/summary/route.ts`, `src/app/globals.css`, `src/app/space/calendar-view.tsx`, `src/app/space/notification-center.tsx`, `src/app/space/page.tsx`, `src/app/space/trips-workspace.tsx`, `src/components/app-dialog.tsx`.
- Логика: `src/lib/calendar-core.mjs`, `src/lib/home-summary-core.mjs`, `src/lib/notification-core.mjs`, `src/lib/notification-core.d.mts`, `src/lib/notification-time-core.mjs`, `src/lib/notification-time-core.d.mts`.
- Регрессии: `tests/calendar-navigation.test.mjs`, `tests/db-diagnostics.test.mjs`, `tests/e2e/photo-browser-flow.spec.ts`, `tests/e2e/two-user-flow.spec.ts`, `tests/home-navigation.test.mjs`, `tests/integration/postgres.test.mjs`, `tests/notifications.test.mjs`.

## Проверки

- `npm.cmd run local:release-gate` — PASS. Включал unit/API, локальные PostgreSQL/RLS, локальное S3, Mailpit, сборку приложения, проверку схемы и E2E.
- Playwright — **16/16 PASS**: Chromium desktop, Chromium iPhone 15 Pro Max, WebKit iPhone 16 Pro Max и компактный WebKit. Фактически загружены и декодированы JPEG, PNG, WebP, HEIC и HEIF; проверена приватность фотографий у второго аккаунта.
- PostgreSQL — локальный контейнер PostgreSQL 19. Миграционный журнал: **26 версий**, `applied=0`, `skipped=26`; состояние проверено read-only. Проверки интеграции/RLS использовали только локальную тестовую базу.
- S3 и почта — локальные RustFS и Mailpit. Внешний Timeweb S3 и реальный SMTP не проверялись.
- `npx.cmd tsc --noEmit` — PASS.
- `npm.cmd run lint` — PASS.
- `npm.cmd run build` — PASS, стандартный Next.js 16.5.0/Turbopack build.
- `git diff --check` — PASS.
- Windows smoke: `https://two.test:13443/api/health` — HTTP 204; `http://127.0.0.1:18025` — HTTP 200.

Docker-стенд оставлен запущенным. Основные локальные адреса: `https://two.test:13443`, Mailpit — `http://127.0.0.1:18025`.

## Миграции и следующий релиз

В этом изменении SQL и миграции не менялись. В репозитории находятся:

`2026120701_invites_rate_limits.sql`; `2026120801_couple_entries.sql`; `2026120802_couple_photos.sql`; `2026120803_storage_deletion_outbox.sql`; `2026120804_couple_rls.sql`; `2026120901_profile_calendar_wishlist.sql`; `2026120902_calendar_event_occurrences.sql`; `2026120903_photo_calendar_links.sql`; `2026120904_couple_albums.sql`; `2026120905_wishlist_images.sql`; `2026120906_collection_workflows.sql`; `2026120907_birthday_visibility.sql`; `2026120908_calendar_time_zones.sql`; `2026120909_collection_details.sql`; `2026120910_trip_album_links.sql`; `2026120911_notifications.sql`; `2026120912_calendar_occurrence_overrides.sql`; `2026120913_couple_cover_photo.sql`; `2026120914_collection_modules.sql`; `2026120915_trips.sql`; `2026120916_shared_finances.sql`; `2026120917_memories_privacy_media.sql`; `2026120918_notification_web_push.sql`; `2026120919_photo_album_legacy_write_compat.sql`; `2026121201_trip_booking_attachments.sql`; `2026121202_outbox_conflict_visibility.sql`.

Локальная база уже содержит все 26 версий. Сколько миграций потребуется production, без актуального read-only сравнения `schema_migrations` установить нельзя. Перед релизом сначала сравнить ledger и фактическую схему production; применять только отсутствующие версии штатным защищённым runner, последовательно. Не применять список вслепую.

## Оставшиеся блокеры и ограничения

- Production SQLSTATE `42501` **не устранён и не подтверждён как исправленный**. Локальная запись фотографии под локальной runtime-ролью не доказывает наличие нужных прав в production. Нужна безопасная диагностика в действующем production-окружении и отдельное решение по минимальным правам/миграции, если дефект подтвердится.
- Внешние Timeweb PostgreSQL, S3, SMTP и реальная доставка Push не проверялись.
- Мобильные профили проверены в эмуляции Chromium/WebKit, не на физических iPhone.
- Тесты не являются подтверждением production-готовности.

SHA локального коммита приведён в итоговом сообщении после фиксации изменений.

## Финальная проверка диагностического изменения

В фото-маршрут после открытия транзакции добавлена read-only сверка transaction-local `app.user_id` и `app.couple_id` с уже авторизованным пользователем и выбранной парой. В диагностике сохраняются только два результата сравнения (`userMatches` / `coupleMatches`), сами значения GUC, идентификаторы пользователя и пары не логируются. Дополнительно ошибки этапов записи фото различаются по точным SQL-операциям; для PostgreSQL допускаются только безопасные типизированные сведения об объекте, без текста исключения, SQL, параметров и stack trace. Тесты проверяют и допустимую, и недопустимую диагностику.

Standalone production diagnostic синхронизирован с исходником: текст поясняет, что каталоговая проверка не наблюдает GUC конкретного HTTP-запроса, а advisory privilege отображается как `pg_catalog.pg_advisory_xact_lock(bigint)`. Локальный Docker test-runner получает этот внешний файл отдельным read-only mount; конфигурация проверена через `docker compose config`.

В E2E добавлена фактическая загрузка синтетического общего фото в альбом путешествия, проверка `tripId`/связи альбома, декодирование миниатюры и доступа второго участника. Существующие браузерные сценарии также проверяют личное фото, общие и личные альбомы, приватный отказ второму участнику и декодирование JPEG, PNG, WebP, HEIC и HEIF.

Финальный `npm.cmd run local:release-gate` на текущем коде завершился успешно: Docker-сборка приложения на Node.js 22 прошла; интеграционный набор — **350 PASS, 0 FAIL, 1 SKIP**; схема локальной PostgreSQL 19 прошла read-only state check (**26 миграций зарегистрированы, 0 применено, 26 пропущено**); E2E — **16/16 PASS** в Chromium desktop, Chromium iPhone 15 Pro Max, WebKit iPhone 16 Pro Max и компактном WebKit. Единственный пропуск — внешний Timeweb S3 integration test, который намеренно не запускался; локальная проверка использовала только RustFS. Стенд пересобран и оставлен запущенным.

Эта диагностика не устанавливает причину или исправление production SQLSTATE `42501`: производственная база не проверялась, а локальные PASS не подтверждают рабочие права или политики production. Новый GUC-лог даст ограниченный контекст только при последующем воспроизведении ошибки на опубликованном коде. Перед публикацией остаются read-only preflight production, контролируемое применение отсутствующих production-миграций и отдельная проверка фото-пути после публикации.

В эту финальную итерацию входят диагностические изменения в `TWO-production-diagnostic.txt`, `scripts/diagnose-production-photo-permissions.mjs`, `src/app/api/couples/photos/route.ts`, `src/lib/image-diagnostics.mjs`; регрессии в `tests/image-diagnostics.test.mjs`, `tests/production-photo-diagnostics.test.mjs`, `tests/memories.test.mjs`, `tests/security-core.test.mjs`, `tests/e2e/two-user-flow.spec.ts`; а также read-only mount в `docker-compose.integration.yml`. Production, Git remote и deployment не затрагивались.

После финального gate отдельно повторены `npx.cmd tsc --noEmit`, `npm.cmd run lint`, стандартный `npm.cmd run build` и `git diff --check` — все PASS.

## План контролируемой публикации

Ниже — команды для будущего ручного запуска, не выполнявшиеся в этой итерации.

Из `C:\Two` после проверки удалённого `main`:

```powershell
git switch main
git pull --ff-only origin main
git merge --ff-only codex/two-3-3-2-travel
git diff --check
git push origin main
```

Если fast-forward невозможен или `main` изменился неожиданно — остановиться и пересмотреть план; не применять reset/force-push. После публикации выбрать в Timeweb точный новый коммит, поставить команду запуска `npm run maintenance`, выполнить deployment в техническом режиме и убедиться, что `/api/health` отвечает 204, а пользовательские маршруты — 503.

Перед миграцией открыть консоль целевого контейнера и выполнить read-only проверку:

```sh
ALLOW_PRODUCTION_READONLY_PREFLIGHT=1 npm run db:preflight:production
```

Продолжать только если guard подтвердил `default_db`, ledger показывает ожидаемые 24 уже применённые версии до `2026120919`, а pending list содержит ровно `2026121201_trip_booking_attachments.sql` и `2026121202_outbox_conflict_visibility.sql`. Затем применить очередь:

```sh
ALLOW_PRODUCTION_MIGRATIONS=1 npm run db:migrate:production
```

Runner применяет только отсутствующие версии в сортированном порядке, пропускает ledger-версии и фиксирует каждую миграцию в отдельной транзакции. При ошибке очередь останавливается; транзакция неуспешной версии откатывается, maintenance остаётся включённым. После успеха повторить read-only preflight с одноразовым флагом и проверить 26 версий и отсутствие pending migrations. Затем вернуть штатную команду `npm run start:production`, сохранить health check `/api/health` и проверить `/api/health/readiness`, вход, фото-метаданные/фактическую загрузку и чтение общего и личного фото, альбом путешествия, календарь и уведомления. Не считать HTTP 200 планировщика доказательством доставки Push.

### Переменные для production

- Приложение и PostgreSQL: `NODE_ENV=production` (Timeweb), `APP_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`; CA-файл `certs/root.crt` должен присутствовать в собранном приложении. DB client и migration runner используют TLS с `rejectUnauthorized: true`; отдельная переменная для отключения TLS не предусмотрена.
- Mail: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`.
- Приватное файловое хранилище: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `STORAGE_CLEANUP_SECRET`.
- Если включены уведомления: `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_CONTACT`, `NOTIFICATION_WORKER_SECRET`, `NOTIFICATION_SUBSCRIPTION_SECRET`. `SERVICE_DIAGNOSTICS_SECRET` — отдельный необязательный bearer secret только для закрытой read-only диагностики.
- Одноразовые точные DB цели: `PRODUCTION_DB_TARGETS` — JSON-массив `{host,port,database}`; для read-only preflight `PRODUCTION_OPERATION_DB_HOST`, `PRODUCTION_OPERATION_DB_PORT`, `PRODUCTION_OPERATION_DB_NAME`; для очереди миграций `PRODUCTION_MIGRATIONS_DB_HOST`, `PRODUCTION_MIGRATIONS_DB_PORT`, `PRODUCTION_MIGRATIONS_DB_NAME`. Во всех тройках должны совпадать точные фактические host/port/database. `NONPRODUCTION_DB_ALLOWLIST` может отсутствовать для production-режима; если задан, должен быть корректным JSON-списком без совпадений с production целью.
- `ALLOW_PRODUCTION_READONLY_PREFLIGHT=1` и `ALLOW_PRODUCTION_MIGRATIONS=1` задаются только перед соответствующей ручной командой в её процессе. Не сохранять их в постоянных переменных приложения. Для миграции используются production migration credentials через `DB_USER`/`DB_PASSWORD`; read-only preflight не доказывает наличие у этой роли всех прав DDL.
- `TRUST_PROXY_IP_HEADER` необязателен: задавать только если подтверждено, что доверенный edge proxy переписывает `X-Real-IP`. Без него IP-ограничение пропускается, остальные ограничения rate limiting сохраняются.

### Откат приложения

Если после включения штатной версии проверки не проходят, сначала вернуть приложение в `npm run maintenance`, затем переключить Timeweb на известный коммит `bca3159` и запустить `npm run start:production`. Миграции вниз не запускать. По коду `2026121201` добавляет поля и отдельную RLS-таблицу вложений, сохраняет старые поля бронирований и расширяет допустимые типы; `2026121202` сохраняет сигнатуры cleanup-функций и меняет только конфликтную идемпотентную вставку. Старый маршрут `bca3159` продолжает использовать прежние поля `trip_bookings` и прежние допустимые типы; новые столбцы имеют defaults, а таблица вложений старым кодом не используется. Поэтому приложение можно откатить, оставив новую схему на месте. Созданные новой версией вложения и записи при откате не удаляются, но старый интерфейс может их не показывать. Если 1201 зафиксировалась, а 1202 нет, оставить maintenance, устранить причину и повторить штатный queue runner: он продолжит с первой незарегистрированной версии. Database restore/down migration не входит в этот план; владелец отдельно принял решение не создавать новую резервную копию.

Production `42501` всё ещё не доказана устранённой: известный catalog preflight проверяет права/политики, но не значения GUC внутри живой транзакции фото-запроса. Новые безопасные логи дают только этап, SQLSTATE, допустимое имя объекта и два boolean-сравнения контекста при повторном сбое. Для подтверждения после релиза требуется контролируемо повторить фотооперацию и проверить request ID в логах; при несовпадении контекста или новом отказе оставить публикацию в maintenance/откатить код согласно процедуре выше и разбирать конкретный объект без отключения RLS.
