# TWO: эксплуатация и выпуск

## Среды и секреты

Храните секреты только в менеджере переменных среды соответствующего приложения Timeweb. Не добавляйте их в Git, `.env.example`, клиентский код или логи.

| Настройка | Значение / правило |
| --- | --- |
| `APP_URL` | `https://only-two.ru` для production; тестовая среда должна иметь свой HTTPS origin |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Параметры PostgreSQL; приложение проверяет TLS по `certs/root.crt` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | Учетные данные почтового сервера |
| `S3_ENDPOINT` | `https://s3.twcstorage.ru` |
| `S3_REGION` | `ru-1` |
| `S3_BUCKET` | `two-photos` |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Ключи выделенной учётной записи хранения |
| `STORAGE_CLEANUP_SECRET` | Отдельный случайный Bearer, 32–512 печатных ASCII-символов без пробелов, предпочтительно base64url |
| `TWO_STORAGE_CLEANUP_ENABLED` | Только сервер. 1 включает расписание, 0 или отсутствие выключает |
| `WEB_PUSH_VAPID_PUBLIC_KEY` | Необязательный публичный VAPID ключ для авторизованной подписки браузера |
| `WEB_PUSH_VAPID_PRIVATE_KEY` | Необязательный серверный VAPID секрет; не использовать `NEXT_PUBLIC_` |
| `WEB_PUSH_CONTACT` | HTTPS URL или mailto контакт VAPID |
| `NOTIFICATION_WORKER_SECRET` | Отдельный случайный bearer secret не короче 32 байт, только scheduler и server |
| `NOTIFICATION_SUBSCRIPTION_SECRET` | Base64url-encoded 32-byte key для шифрования push subscriptions и endpoint hashes |
| `SERVICE_DIAGNOSTICS_SECRET` | Необязательный отдельный bearer secret не короче 32 байт для внутренней read-only диагностики; не переиспользовать cleanup/worker secrets |
| `TRUST_PROXY_IP_HEADER` | Необязательная настройка; задавать только после проверки, что edge proxy переписывает `X-Real-IP` |

Все переменные выше уже распознаются кодом приложения. Для Timeweb необходимо добавить их в серверную конфигурацию окружения тестового приложения; значения S3 и `STORAGE_CLEANUP_SECRET` сейчас остаются необязательными и требуют отдельного созданного владельцем ресурса. Для PostgreSQL-тестов требуются отдельные `TWO_TEST_DB_*`; для S3-тестов — отдельные `TWO_TEST_S3_*`. Ни одна из тестовых переменных не должна совпадать с рабочими целями.

Для production укажите `APP_URL=https://only-two.ru`. CSRF проверка принимает только этот origin и его фиксированный sibling `https://www.only-two.ru`; тестовые среды принимают только собственный `APP_URL`. Публичные DNS/TLS записи для обоих доменов должны вести к приложению. Не передавайте origin из `Host` или forwarded-заголовков.

## PostgreSQL и миграции

Для тестирования создайте отдельную непроизводственную PostgreSQL-базу и заполните только `TWO_TEST_DB_*`. Не используйте production `DB_*` как тестовую цель. Интеграционный тест включается явным `TWO_ENABLE_PG_INTEGRATION_TESTS=1`; он проверяет точный тестовый target и откатывает fixture-транзакцию. Перед применением миграций на любой целевой базе сначала просмотрите все файлы очереди и выполните проверку на отдельной одноразовой базе.

RLS применяется к таблицам пользователей, пространств, календаря, коллекций, фотографий, альбомов, вишлиста, памятных дат, уведомлений, детских дней рождения, приглашений и очереди удаления S3. Runtime роль не должна иметь `SUPERUSER` или `BYPASSRLS`; миграция откажется работать при наличии таких полномочий. Каждый запрос приложения выполняется в транзакции с контекстом, полученным из проверенной серверной сессии, а `set_config(..., true)` сбрасывает значения при завершении транзакции. Не выдавайте runtime-пользователю обходные права. Перед применением миграции проверьте реальную роль через отдельную тестовую базу и протестируйте основные сценарии.

Миграции выполняются вручную; `build`, `start` и deploy не применяют SQL. Очередь отсортирована именами файлов `2026120701`, `2026120801–0804` и `2026120901–0911`. Последние изменения добавляют календарные исключения и IANA-зоны, альбомы и события поездок, приватные изображения желаний, структурированные JSONB-детали коллекций и внутренние уведомления; `2026120904_couple_albums.sql` выполняет безопасную миграцию существующих записей воспоминаний внутри транзакции. Runner записывает примененные версии в `schema_migrations`. Для любых изменений с данными сначала проверьте полный порядок и SQL на отдельной disposable-базе; автоматического down-runner нет.

## Внутренние уведомления и Web Push

`GET /api/notifications` по-прежнему формирует owner-scoped in-app inbox. После миграции `2026120918_notification_web_push.sql` пользователь может отдельно включить Web Push в центре. Endpoint и browser keys шифруются, endpoint lookup хранится как HMAC, таблицы подписок и outbox включают `ENABLE/FORCE ROW LEVEL SECURITY`. Worker не получает глобальный доступ к данным пар: он устанавливает RLS-контекст конкретного владельца для чтения и использует отдельное служебное право только на таблицы своей очереди. Нейтральный payload не раскрывает событие, имя или дату.

Для фоновой доставки задайте все пять `WEB_PUSH_*`, `NOTIFICATION_WORKER_SECRET` и `NOTIFICATION_SUBSCRIPTION_SECRET` в server-side secret store. Внешний доверенный scheduler вызывает `POST https://<APP_URL>/api/internal/notification-delivery` каждую минуту, без тела, с `Authorization: Bearer <NOTIFICATION_WORKER_SECRET>`. Используйте отдельный секрет от `STORAGE_CLEANUP_SECRET`; не храните его в URL/логах/клиентском бандле. Код не запускает scheduler автоматически при build/start. Наличие native cron в конкретном Timeweb тарифе этим изменением не проверено; если его нет, нужен отдельный изолированный cron/service.

## Health, readiness и внутренняя диагностика

`GET /api/health` остаётся liveness endpoint для платформенного health check. Он возвращает HTTP 204 и не открывает соединений с PostgreSQL, S3, SMTP или Web Push.

`GET /api/health/readiness` делает только PostgreSQL `SELECT 1` и отвечает HTTP 204/503 без деталей ошибки. Не заменяйте им текущий Timeweb liveness health check без отдельной настройки платформы.

`POST /api/internal/service-diagnostics` требует отдельный bearer `SERVICE_DIAGNOSTICS_SECRET` и пустое тело. Endpoint выполняет PostgreSQL `SELECT 1`, S3 `HeadBucket` на сконфигурированном bucket и SMTP `verify()` без отправки письма. Ответ ограничен request ID, временем, duration и фиксированными status/category; внутренние адреса, SQLSTATE, provider response, email и секреты не возвращаются. Недоступность DB даёт общий `FAIL`; ошибки optional S3/SMTP — `DEGRADED`.

Оба планировщика работают в supervisor вне Route Handler. Статус SKIP в diagnostics не подтверждает запуск. Проверяйте отдельные строки notification-scheduler и storage-cleanup-scheduler в журнале приложения. Diagnostics route сама не вызывает workers и не изменяет данные, но открывает соединения с настроенными сервисами; не включайте её в liveness/CI и вызывайте только оператором.

## Настройка Timeweb S3

Создайте приватный bucket `two-photos` и выделите отдельные S3 credentials для TWO. Учитывайте, что ключи Timeweb могут давать доступ ко всем бакетам аккаунта; не переиспользуйте аккаунт с пользовательскими резервными копиями. Задайте перечисленные выше переменные в серверном окружении. Код принимает только HTTPS endpoint `s3.twcstorage.ru` и region `ru-1`; он возвращает service unavailable, если параметры неполны или неверны.

Настройте CORS bucket так:

- Allowed origins: `https://only-two.ru`, `https://www.only-two.ru`;
- Allowed methods: `POST`;
- Allowed headers: `Content-Type` (и только дополнительные заголовки, которые реально потребует браузер/SDK при проверке);
- публичный ACL и публичный website hosting не включать.

Добавьте lifecycle expiration только для `pending/` с запасом на завершение загрузки (рекомендуемый начальный срок — 7 дней). Не применяйте lifecycle к `avatars/` или `couples/`: эти объекты управляются outbox.

## Очистка S3 outbox

### Порядок включения

1. Оставить TWO_STORAGE_CLEANUP_ENABLED=0 при публикации. Проверить наличие отдельного STORAGE_CLEANUP_SECRET в секретах Timeweb. Не использовать NOTIFICATION_WORKER_SECRET повторно. Неверный флаг или некорректный секрет при 1 дают disabled category=configuration. Приложение и уведомления продолжают работать. Не передавать секрет в браузер, URL, командную строку или логи.
2. Убедиться, что во всех репликах установлена версия с блокировкой. Отключить дублирующий cron, CI или внешний планировщик. На каждой реплике свой таймер, общая транзакционная блокировка PostgreSQL исключает одновременную работу, но не два последовательных запуска в одном интервале. Для строгого расписания оставить флаг включённым только на одном экземпляре.
3. Подтвердить приватность, резервирование и доступность S3 и завершение миграций. При согласованном доступе к production выполнить приведённую ниже проверку только для чтения в проверенной сессии default_db. Перед первым разрешением удаления сверить происхождение накопившихся задач. Не отправлять пробный POST для диагностики, он действительно удаляет объекты.
4. После одобрения владельца установить TWO_STORAGE_CLEANUP_ENABLED=1 и перезапустить npm run start:production. После GET /api/health → 204 первый POST немедленный, далее каждые 300 с через 127.0.0.1 на порт приложения, без редиректов и тела. Уведомления остаются независимыми (60 с). Build, миграции, npm run start, dev и maintenance не запускают расписание. При смене процесса Next оба таймера восстанавливаются после новой готовности.
5. Наблюдать минимум два интервала. Для отключения поставить 0 и перезапустить все экземпляры. Флаг управляет только расписанием. Существующий защищённый POST /api/internal/storage-cleanup и вызовы после пользовательских операций остаются рабочими. Для полной паузы прекратить внешние вызовы и дождаться перехода всех реплик в maintenance.

### Проверка очереди до первого запуска

Только в согласованной SQL-консоли без логирования параметров, на существующей роли приложения. Проверить точную цель по плану релиза. Запустить весь блок в одной сессии. Последний SELECT к messaging.files выполнять только после 29 миграций. При ошибке завершить ROLLBACK. Локальный контекст работника действует только до отката.

~~~sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SELECT current_database()='default_db' AS target_ok,
       current_setting('transaction_read_only')='on' AS readonly_ok,
       (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls_ok,
       has_function_privilege('pg_catalog.pg_try_advisory_xact_lock(integer,integer)','EXECUTE') AS lock_ok;
SELECT set_config('app.storage_worker','1',true);
SELECT count(*) AS queued,
       count(*) FILTER (WHERE next_attempt_at<=now()) AS due,
       count(*) FILTER (WHERE attempts>0) AS retries,
       max(attempts) AS max_attempts,
       count(*) FILTER (WHERE object_key !~ '^(avatars|wishlists|couples|pending/couples|trips)/') AS unexpected
FROM public.object_storage_deletions;
SELECT count(*) FILTER (WHERE expires_at<now()) AS expired_photos,
       count(*) FILTER (WHERE expires_at>=now()) AS pending_photos
FROM public.couple_photo_uploads;
SELECT state,count(*) AS due,count(*) FILTER (WHERE attempts>0) AS retries
FROM messaging.files WHERE expires<=now() GROUP BY state;
ROLLBACK;
~~~

Нужны все четыре true, unexpected=0, отсутствие linked среди просроченных и понятный объём очереди. При неожиданном числе записей, повторных ошибках или неизвестном происхождении оставить 0. FORCE RLS ограничивает видимость. Отсутствие строк в этом контексте не доказывает отсутствие ссылок на объекты в пользовательских данных. Общая очередь доверяет транзакционным записям приложения. Если целостность старой очереди вызывает сомнение, попросить DBA сверить агрегированные пересечения ключей с активными фото, миниатюрами, аватарами, желаниями и документами на изолированной копии с полной видимостью, не отключая RLS и не выдавая права приложению.

### Контроль работы

- [storage-cleanup-scheduler] tick result=PASS status=200 означает success=true, допустимые счётчики и retrying=0 в текущей партии. Не означает пустую очередь. Сравнить агрегаты через несколько интервалов.
- FAIL category=retrying означает частичный сбой даже при HTTP 200. При 401 сверить секрет, при 503 проверить конфигурацию S3. При network, timeout, invalid_response или 500 проверить доступность сервиса, права, совместимость схемы и журнал без тел запросов. При повторении отключить таймер и устранить причину. 409 busy означает занятую блокировку. Не форсировать новые запросы.
- HTTP ожидается до 120 с, ответ до 4096 байт. Сервер начинает новые удаления в пределах 60 с от начала обработки выбранной партии, оставляя запас на две последовательные операции S3 по 20 с и завершение SQL. Таймаут клиента не снимает блокировку продолжающейся транзакции. При аварийном завершении PostgreSQL откатывает незавершённую транзакцию. S3 не откатывается, поэтому удаление уже отсутствующего ключа повторяемо.
- Один проход переносит до 10 истёкших фотосессий в outbox, обрабатывает до 10 готовых задач object_storage_deletions и, только при TWO_MESSAGING_ENABLED=1, до 10 истёкших pending/ready/discard из messaging.files. На файл чата приходится до двух удалений. Обработка последовательная, без обхода бакета. linked в действующей и архивной переписке не выбираются. Счётчики относятся к задачам. Ошибки остаются в БД с увеличивающейся задержкой. Не удалять строки вручную.

## Выпуск приложения на Timeweb

1. Проверьте незакоммиченные изменения, затем создайте проверяемый release в принятом владельцем процессе Git; этот документ не выполняет commit/push.
2. Установите Node.js согласно `package.json`/lockfile и выполните `npm ci` в CI/build environment.
3. Команда сборки: `npm run build`. Команда запуска production: `npm run start:production`. Не добавляйте миграции или очистку БД в build/start hooks.
4. Настройте серверные переменные среды, домены и TLS; сначала используйте тестовое приложение и отдельную базу.
5. Проверьте публичную главную страницу, вход и выход тестовой учетной записи, пару из двух тестовых участников, отрицательный доступ к чужой паре, загрузку/просмотр/удаление тестового изображения и загрузку offline page.
6. После deploy проверьте HTTPS для обоих доменов, формы на соответствующих origin, redirect после входа, почтовые ссылки на canonical `APP_URL`, корректную работу service worker и отсутствие API/авторизованных ответов в Cache Storage.
7. Ручное применение production-миграций является отдельным решением владельца и не входит в release/deploy команду. Сначала подтвердите тестовый результат, точную цель и backup/restore.

## Проверка после выпуска и восстановление

- Сборка/статические проверки: `npm.cmd test`, `npx.cmd tsc --noEmit`, `npm.cmd run lint`, `npm.cmd run build`, `git diff --check`.
- PostgreSQL-интеграция и API smoke должны быть запущены отдельно с выделенной тестовой базой/тестовым приложением; пропуск теста не считается успешным прогоном.
- Если вход/сессии не работают: проверьте `APP_URL`, HTTPS, cookies и часы серверов; не отключайте CSRF или cookie-флаги.
- Если почтовые ссылки указывают не туда: исправьте `APP_URL` в окружении и повторите тест регистрации на тестовом адресе.
- Если S3 временно недоступен: не удаляйте строки outbox вручную; восстановите соединение/credentials и проверьте повторный вызов cleanup endpoint.
- Если migration runner сообщил ошибку: остановите очередь, сохраните текст ошибки без секретов, проверьте `schema_migrations` read-only и восстановитесь по заранее подготовленному backup/runbook. Не повторяйте миграцию вслепую.
- После выхода пользователя приватные API-ответы не должны присутствовать в Cache Storage. При подозрении на утечку остановите релиз, отключите публикацию приватного контента и сохраните диагностические журналы без cookies, токенов, email и S3 URL.

## Переменные окружения и готовность Timeweb

Проект уже читает следующие имена; наличие значения в кабинете Timeweb этим аудитом не проверялось.

| Переменная | Поддерживается кодом | Требование к тестовой среде Timeweb |
| --- | --- | --- |
| `APP_URL` | Да | HTTPS URL именно тестового домена; задаёт origin CSRF, metadata и ссылки в письмах |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Да | Отдельная тестовая БД и роль без `SUPERUSER`/`BYPASSRLS`; TLS CA должен соответствовать серверу |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | Да | Тестовый отправитель/почтовый ящик; реальные пользователи не должны получать тестовые письма |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Да | Отдельный приватный тестовый bucket и изолированные ключи; код принимает только HTTPS endpoint Timeweb S3 и регион `ru-1` |
| `TWO_DEPLOYMENT_ENV` | Да | `staging` включает fail-closed staging конфигурацию и внешний Basic Auth gate |
| `STAGING_DB_HOST`, `STAGING_DB_PORT`, `STAGING_DB_NAME`, `STAGING_DB_TARGETS`, `STAGING_DB_SSL`, `STAGING_DB_CA_FILE` | Да, staging tools/runtime | Только `two_stage`, exact target list, `verify-full` и CA-файл внутри `certs/` |
| `STAGING_DB_RUNTIME_ROLE`, `STAGING_DB_MIGRATOR_ROLE` | Да | Разные роли; runtime без ownership, `SUPERUSER`, `BYPASSRLS`, `CREATEDB` и membership в migrator |
| `STAGING_S3_ENDPOINT`, `STAGING_S3_REGION`, `STAGING_S3_BUCKET`, `STAGING_S3_ACCESS_KEY_ID`, `STAGING_S3_SECRET_ACCESS_KEY` | Да, только staging | Фиксированный bucket `two-test-integration`; отдельный S3 additional user должен иметь No access к `two-photos` |
| `STAGING_SMTP_HOST`, `STAGING_SMTP_PORT`, `STAGING_SMTP_USER`, `STAGING_SMTP_PASSWORD`, `STAGING_SMTP_SANDBOX`, `STAGING_SMTP_ALLOWED_RECIPIENTS` | Да, только staging | Отдельный sandbox sender; non-empty normalized JSON allowlist адресов владельца; generic `SMTP_*` отвергаются |
| `STAGING_ACCESS_USER`, `STAGING_ACCESS_PASSWORD` | Да, только staging | Basic Auth для всех путей/API; пароль не менее 24 байт UTF-8 |
| `STAGING_DB_ADMIN_*`, `STAGING_DB_MIGRATOR_PASSWORD`, `STAGING_DB_RUNTIME_PASSWORD`, `ALLOW_STAGING_DATABASE_OPERATION`, `STAGING_DATABASE_CONFIRM` | Только одноразовый operator process | Не хранить в Timeweb app и `.env.local`; разрешено передавать staging runner только после подтверждения цели |
| `TWO_STAGING_PREFLIGHT_DB_READONLY` | Только одноразовый read-only preflight process | Позволяет staging preflight выполнить SELECT-only проверки; не хранить в app |
| `ALLOW_STAGING_S3_PREFLIGHT`, `STAGING_S3_PREFLIGHT_CONFIRM`, `STAGING_S3_BUCKET_SCOPE_CONFIRM`, `ALLOW_STAGING_S3_WRITE`, `STAGING_S3_WRITE_CONFIRM` | Только одноразовый процесс оператора | Panel-confirmed no read/write on other buckets; visible names are WARN; one synthetic object only in `two-test-integration` after separate write confirmation |
| `STORAGE_CLEANUP_SECRET` | Да | Случайный секрет не менее 32 байт; установить в приложении и в secret store scheduler |
| `TRUST_PROXY_IP_HEADER` | Да, необязательная | Пустое значение безопасно оставляет IP bucket выключенным; включать `x-real-ip` только после проверки прокси |
| `TWO_TEST_DB_*`, `TWO_ENABLE_PG_INTEGRATION_TESTS`, `TWO_TEST_DB_DISPOSABLE` | Только тестовый runner | Не добавлять в постоянное окружение приложения; передавать только тестовому процессу |
| `TWO_TEST_S3_*`, `TWO_ENABLE_S3_INTEGRATION_TESTS` | Только тестовый runner | Не добавлять в постоянное окружение приложения; использовать только bucket с префиксом `two-test-` |

Приложение не читает отдельные env-переменные для CORS. TLS сайта обеспечивается доменом/сертификатом Timeweb и security headers Next.js; staging PostgreSQL uses `STAGING_DB_CA_FILE` with verify-full, while other app modes use `certs/root.crt`. CORS для браузерной загрузки настраивается на приватном S3 bucket и разрешает только точный HTTPS origin и POST upload. Для staging создать S3 additional user: Read/Write на `two-test-integration`, No access на `two-photos` и все остальные bucket. Приложение не обращается к production bucket; операторский preflight выполняет только немодифицирующий `HeadBucket`, а панель Timeweb должна подтвердить фактическую изоляцию ключа.

### Staging DB runner

| Command | Purpose |
| --- | --- |
| `npm run staging:preflight` | Unified local PASS/FAIL/BLOCKED report; PostgreSQL is local-only unless the one-time read-only flag is set |

Staging DB commands use a separate fixed runner and do not load `.env.local`:

| Command | Purpose |
| --- | --- |
| `npm run db:staging:connection` | Confirm database identity, runtime role and `SELECT 1` |
| `npm run db:staging:diagnose` | Stage DNS, TCP, PostgreSQL SSLRequest, verified TLS, runtime authentication and read-only SQL |
| `npm run db:staging:permissions` | Check role attributes, table ownership and migration-role separation |
| `npm run db:staging:state` | Read-only check of public-schema emptiness, baseline marker and migration journal |
| `npm run db:staging:init` | Apply frozen baseline to an empty schema or resume a matching baseline-only schema, then migrate transactionally |
| `npm run db:staging:migrate` | Apply the fixed migration queue to an initialized staging database without reapplying its historical baseline |
| `npm run db:staging:schema` | Verify required tables/columns and runtime grants |
| `npm run db:staging:rls` | Verify forced RLS, policies, member-capacity trigger and role separation |

Every command requires `TWO_DEPLOYMENT_ENV=staging`, exact target/production lists, `STAGING_DB_SSL=verify-full`, CA file, `ALLOW_STAGING_DATABASE_OPERATION=1` and `STAGING_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_STAGING_ONLY`. Set these flags only in the short-lived operator process. `db:staging:init` uses the frozen `database/baselines/20261208_staging_initial.sql` baseline, whose normalized SHA-256 matches the baseline marker recorded by staging from commit `d21d734`. It can initialize an empty `two_stage` or safely continue a baseline-only database with that exact marker and no migration journal: it skips baseline SQL, then applies the fixed migration queue transactionally. Unknown marker hashes or non-empty unmarked schemas are refused. `database/schema.sql` is a cumulative current reference and must not replace the frozen staging baseline. `db:staging:migrate` is for a database with both the recognized marker and migration journal; it validates role separation, applies only the fixed queue under the shared advisory lock, skips recorded versions and refreshes runtime grants. Both commands reject production/other databases and roll back failed migration transactions. Never run this runner on `default_db` or production.

The staging app requires `TWO_DEPLOYMENT_ENV=staging`, exact `APP_URL=https://stage.only-two.ru`, `two_stage`, staging-only S3/SMTP variables, a 32-byte cleanup secret and a strong Basic Auth gate. Basic Auth protects every route except the empty `204` health check on `GET/HEAD /api/health` and the cleanup endpoint with its valid bearer on the exact `POST /api/internal/storage-cleanup` path. Responses are noindex/no-store and `/robots.txt` disallows crawling. The mailer refuses addresses outside `STAGING_SMTP_ALLOWED_RECIPIENTS`, and registration avoids creating accounts for non-allowlisted addresses. `STAGING_SMTP_SANDBOX=1` is an explicit configuration attestation; the owner still verifies the provider sandbox/test sink. `npm run staging:preflight` runs the unified local checks and only performs PostgreSQL SELECTs when its one-off `TWO_STAGING_PREFLIGHT_DB_READONLY=1` flag is present; it never migrates or writes. For S3, run `scripts/check-staging-s3.ps1`: it requires an operator confirmation that Timeweb shows no read/write access to any other bucket, then prompts for endpoint/region and dedicated staging credentials. The production-bucket check is a non-modifying `HeadBucket` that must return HTTP 403; network errors and 404 fail, and that response does not prove full object isolation. If `ListBuckets` shows other names, the stage is WARN after the panel confirmation and names are suppressed; this is acceptable for closed staging only. After a separate write confirmation, the preflight uploads, reads, and deletes one uniquely named synthetic object only in fixed `two-test-integration`. Do not put staging operation flags, credentials, or integration test flags in the app environment.

### Ручная проверка PWA на телефонах

После публикации тестовой сборки по HTTPS выполните отдельно:

1. iPhone/iPad: открыть сайт в Safari, проверить `Поделиться → На экран Домой`, запустить установленную и обычную вкладки, войти тестовым аккаунтом.
2. Android: открыть сайт в Chrome, установить через системную подсказку/меню, проверить запуск установленной версии.
3. Открыть покупки онлайн. В обоих браузерах проверить, что в Cache Storage есть только `/_next/static/*`, manifest/icon, `offline.html` и публичная оболочка `/offline-shopping`. Ответов `/api/*`, страниц аккаунта и фотографий там быть не должно. В IndexedDB проверить отсутствие открытого текста товаров.
4. Включить авиарежим, создать список и товар, закрыть и снова открыть приложение. Проверить очередь, изменение количества, отметку «Куплено» и её отмену. На втором устройстве изменить цену другого товара, а на первом без сети отметить этот товар купленным.
5. Восстановить сеть и проверить на обоих устройствах цену, отметку и отсутствие дублей. Повторить с разными правками одного названия и проверить выбор версии. Выйти из аккаунта, проверить недоступность покупок без сети и отсутствие прежних записей при входе в другой аккаунт.
6. Открыть две вкладки, оставить в одной черновик. Сменить тестовую сборку и вернуться из фона. Свободное окно обновляется без плашки и кнопки. Окно с черновиком ждёт отправки или отмены. Проверить тот же сценарий при записи голоса, загрузке фото и изменении покупки. Каждый переход допускает одну автоматическую перезагрузку окна.
7. В профиле проверить строку версии, дату календаря, текущий список и чат. Убедиться, что сохраняются вход, скрытые подсказки, разрешение на Push и открытие переписки и события по уведомлениям. Проверить повторное открытие из 3.4.4 и откат. Уже выполняющийся код 3.4.4 может показать свой старый интерфейс до следующего открытия.

### Проверка веб-версии 3.4.12 после перезапуска

Один раз открыть пространство с интернетом. После загрузки отключить сеть и перезапустить PWA. На главной и в профиле проверить ссылки на сохранённые разделы. Настройки аккаунта, сводка, автомобили, финансовый план на месяц и графики платежей требуют подключения. В финансах проверить отдельный расход без сети и загрузку плана после восстановления связи. В разделе «Дела» снова должен открываться список автомобилей.

При закрытом приложении очередь остаётся на устройстве до следующего открытия. Для проверки входа под другим аккаунтом, снятия общего доступа и повторной отправки после потери ответа использовать только тестовые учётные записи на изолированном стенде. Проверки веб-версии не подтверждают работу нативного приложения iOS.

### Проверка календаря, финансов, коллекций и поездок без сети

Для тестового окружения нужна миграция `2026122901_offline_receipts.sql`. До её применения веб-клиент сохраняет обычный онлайн-режим. Существующие клиенты iOS работают через прежние маршруты. Серверный журнал содержит идентификаторы, хеши и версии операций. Удаление подтверждений может привести к повторной записи расходов при возвращении давно отключённого устройства.

1. Войти в тестовую пару, открыть календарь, заметки, путешествия и финансы с сетью. Перейти в авиарежим и перезапустить PWA. Проверить доступ к загруженным данным.
2. Создать повторяющееся событие, заметку, поездку, точку маршрута, вещь и расход с привязкой к новой поездке. Проверить даты и доли, затем закрыть приложение. Вернуть сеть и открыть TWO. Ожидать отправки очереди, проверить записи и отсутствие дублей на другом устройстве.
3. Изменить одну заметку на двух устройствах без связи между ними. После синхронизации проверить выбор версии и отправку остальных правок. При выходе с неотправленными данными проверить предупреждение. После выхода повторное открытие без сети не должно показывать личные записи.
4. На устройствах с разными аккаунтами проверить, что данные и очередь не переходят между профилями. Для синхронизации после закрытия приложения открыть его снова. При удалении данных сайта теряются неотправленные правки.

### Проверка фотографий и документов без сети

Используйте тестовое хранилище S3 и ту же миграцию журнала операций. Для старых версий API остаются доступными обычные загрузки с сетью. Сценарии для мобильных Chromium и WebKit находятся в `tests/e2e/media-offline.spec.ts`.

1. Открыть галерею, один снимок в полном размере и список вложений брони. Дождаться появления изображения и ссылки «Скачать». Без сети перезапустить приложение и сверить содержимое. В галерее сохраняются миниатюры, для сохранения оригинала нужно открыть сам снимок.
2. Без сети добавить фото, отметить его избранным и прикрепить к брони PDF. Перезапустить приложение, проверить фото и скачать билет. Включить сеть и дождаться исчезновения очереди. При потере ответа после записи повторная отправка с тем же идентификатором должна приводить к одной записи. Закрытое приложение для синхронизации нужно открыть снова.
3. Сделать общий снимок личным с устройства автора. После следующей успешной проверки прав у партнёра на устройстве должны исчезнуть сохранённые копии снимка. Пока устройство отключено, оно не может получить сведения об отзыве доступа.
4. Проверить отмену загрузки до отправки и удаление билета. Проверить очистку при выходе. В Cache Storage не должно быть приватных файлов и подписанных ссылок. Очередь и содержимое файлов зашифрованы в IndexedDB. Для загруженных копий действует лимит 128 МиБ на пространство, старые копии вытесняются первыми. Очередь этим лимитом не ограничена. При нехватке места на устройстве приложение должно сообщить об ошибке и оставить выбранный файл в форме.

### Проверка чата без сети

Нужны включённый мессенджер, существующие таблицы чата и офлайн-режим второго этапа. Для вложений нужно тестовое объектное хранилище. Дополнительная миграция не требуется. Проверки находятся в `tests/e2e/chat-offline.spec.ts` и `tests/offline-chat.test.mjs`.

1. Открыть активную переписку пары с интернетом. При отключённой сети отправить ответ и документ, отменить отдельное сообщение. Перезапустить PWA. Проверить историю, текст, имя файла и статус ожидания. Недавняя история содержит до 120 сообщений. Архивы, поиск на сервере и открытие полученных файлов требуют сети.
2. Перейти в другой раздел и включить сеть. Партнёр должен увидеть сообщения по порядку, без дублей. Потеря подтверждения при создании загрузки или отправке самого сообщения не должна приводить к дублям. Если приложение выгружено из памяти, открыть его снова.
3. Открыть две вкладки, удалить исходное сообщение у партнёра, отправить на него ответ без сети и следом независимое сообщение. После подключения проверить ошибку ответа и доставку следующего сообщения. Проверить повторную попытку и отмену.
4. После смены партнёра проверить блокировку старой очереди. При выходе с неотправленными сообщениями должно появиться предупреждение. Локальные данные чата и исходящие файлы зашифрованы в IndexedDB. Переписка не попадает в Cache Storage. Удаление данных сайта уничтожает неотправленные сообщения.

Идентификатор артефакта создаёт `next build`. Проверяйте совпадение `.next/BUILD_ID`, заголовка `X-Two-Build` у `HEAD /sw.js`, `data-two-build` страницы и параметра `dpl` ресурсов Next. Запускайте один артефакт на всех репликах. При смене номера релиза обновляйте `APP_VERSION` в `src/app/pwa-version.ts`. Не заменяйте отсутствующий заголовок догадкой о версии. Для отката на 3.4.4 предусмотрен точный отпечаток её публичного SW.

Тест `tests/e2e/pwa-transitions.mjs` запускается отдельно от обычного Playwright с включённым SW. Используйте изолированный проект Docker, тестовый сертификат Caddy, тестовые данные и три локальных образа. Начните с 3.4.4. По строкам `SWITCH` меняйте только образ сервиса app в этом проекте в порядке A → B → A → legacy. A и B собираются независимо из одних исходников. Оставляйте браузер и адрес HTTPS неизменными. Тест использует локальный имитатор Push и не подтверждает доставку APNs.

Эмуляция в локальной сборке не подтверждает системный install UX и поведение iOS/Android; эти пункты должны быть выполнены владельцем на реальных устройствах.

## Ограничения текущей проверки

Физическая установка PWA на iOS/Android, настройки Timeweb App Platform, CORS/lifecycle бакета и интеграция с реальными PostgreSQL/S3 требуют отдельной тестовой инфраструктуры и владельца. Успешная локальная сборка не подтверждает их работу и не означает Production Ready.
