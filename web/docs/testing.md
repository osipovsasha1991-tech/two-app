# TWO — тестирование и release gate

## Что проверяется автоматически

| Уровень | Команда | Тип проверки | Внешние сервисы |
| --- | --- | --- | --- |
| Unit/security | `npm run test:unit` | Бизнес-правила, RLS-контекст, privacy, миграционные guard-ы, отказоустойчивость | Нет |
| SMTP | `npm run test:integration:smtp` | Nodemailer ↔ локальный SMTP sink по TCP; проверка русской MIME-темы/тела, recipient guard и недоступного транспорта | Нет, только loopback |
| PostgreSQL | `npm run test:integration:postgres` | Очередь миграций, upgrade с версии 2026120918, повторный запуск, runtime grants, RLS, фото-метаданные, пары, приглашения, outbox | Только точная disposable `TWO_TEST_DB_*` цель |
| S3 | `npm run test:integration:s3` | Реальная загрузка/чтение/замена/удаление одного случайного синтетического объекта | Только отдельно разрешённый приватный `two-test-*` bucket |
| API smoke | `npm run test:integration` | Неавторизованные API, Origin/CSRF и граница сессии | Только вручную запущенное приложение на `127.0.0.1` |
| Browser smoke | `npm run test:e2e` | Главная и Email-first shell, health liveness, горизонтальная прокрутка, изоляция browser contexts | Локальный изолированный Next процесс; Chromium/WebKit |
| Release gate | `npm run release:gate` | Все предыдущие команды, TypeScript, ESLint, production build и `git diff --check` | Gate отказывается запускаться без явных изолированных целей |

Unit/source tests не считаются заменой PostgreSQL, S3, SMTP или браузерных интеграций. В `npm test` три удалённые интеграции (`postgres`, `s3`, `api-smoke`) штатно пропускаются, если их явные флаги выключены. Читайте итоговые `pass/skip` числа; пропуск не является успехом интеграции.

## Windows PowerShell

Обычные локальные проверки:

```powershell
npm.cmd run test:unit
npm.cmd run test:integration:smtp
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
git diff --check
```

Для E2E сначала соберите приложение, установите браузеры один раз, затем задайте только локальный origin:

```powershell
npm.cmd run test:e2e:install
$env:TWO_E2E_APP_URL = 'http://127.0.0.1:39177'
npm.cmd run test:e2e
Remove-Item Env:TWO_E2E_APP_URL
```

Playwright сам запускает `next start` на указанном loopback-порту. В дочерний процесс передаются инертные значения DB/S3/SMTP, порт БД равен `1`, а storage target не проходит валидацию; это защищает E2E smoke от использования рабочей инфраструктуры. Тесты не отправляют форму регистрации и не выполняют запросы создания данных.

## Linux / CI

CI использует Node.js 22 на Ubuntu, disposable PostgreSQL service, ограниченные миграционную и runtime-роли, локальный SMTP sink и Playwright Chromium/WebKit. workflow запускает статические проверки, PostgreSQL migration/RLS suite и browser smoke. S3 integration и API smoke там не выполняются, потому что CI не использует удалённые credentials и не поднимает локальный S3/app fixture. В workflow нет шага deployment.

## PostgreSQL integration

Integration test сам bootstrap-ит только пустую базу без журнала миграций и отказывается, если схема уже содержит таблицы. Используйте исключительно disposable target. Обязательные переменные процесса:

- `TWO_ENABLE_PG_INTEGRATION_TESTS=1`;
- `TWO_TEST_DB_DISPOSABLE=I_UNDERSTAND_THIS_DATABASE_IS_FOR_TESTS_ONLY`;
- `TWO_TEST_DB_HOST`, `TWO_TEST_DB_PORT`, `TWO_TEST_DB_NAME`;
- `TWO_TEST_DB_USER`, `TWO_TEST_DB_PASSWORD` — миграционный login;
- `TWO_TEST_DB_RUNTIME_USER`, `TWO_TEST_DB_RUNTIME_PASSWORD`, `TWO_TEST_DB_RUNTIME_ROLE` — отдельный runtime login/role;
- `TWO_TEST_DB_ALLOWLIST` — точный JSON-массив `{host, port, database}`;
- `PRODUCTION_DB_TARGETS` — непустой JSON denylist целей;
- `TWO_TEST_DB_SSL=0` только для disposable loopback PostgreSQL, либо `TWO_TEST_DB_SSL=1` вместе с `TWO_TEST_DB_CA_FILE`.

Runtime role должна быть заранее создана администратором disposable DB без `SUPERUSER`, `BYPASSRLS`, `CREATEDB`, `CREATEROLE`, владения таблицами и membership в migrator. Test harness выдаёт ей минимальные DML/sequence права на одноразовой схеме, убирает доступ к `schema_migrations`, затем выполняет проверки приложений через отдельный runtime pool. Тест пишет synthetic users/couples/photos/outbox rows и удаляет fixtures по завершении. Не указывайте staging `two_stage`, production DB, app `DB_*` или `.env.local`.

На чистой базе сначала применяется test bootstrap, затем queue до `2026120918_notification_web_push.sql` как модель предыдущего релиза, после чего применяются новые версии, и повторная очередь должна пропустить всё уже записанное. На базе с неизвестной/частичной схемой тест прекращается и не удаляет объекты.

## S3 и API

S3 проверка меняет один синтетический объект в тестовом бакете, затем удаляет его в `finally`. Требуются `TWO_ENABLE_S3_INTEGRATION_TESTS=1`, exact `TWO_TEST_S3_ALLOWLIST` и отдельные `TWO_TEST_S3_*` credentials. Не запускать без подтверждения, что credentials не имеют доступа к `two-photos` и другим рабочим bucket. Эта проверка не доказывает полной IAM изоляции.

API smoke требует `TWO_ENABLE_API_SMOKE_TESTS=1` и `TWO_TEST_APP_URL=http://127.0.0.1:<port>`. Он проверяет только unauthenticated boundaries и не создаёт пользовательские данные. Не задавайте публичный домен даже если он доступен через локальный hosts/proxy.

## Full release gate

`npm run release:gate` сначала проверяет явный `TWO_RELEASE_GATE_FULL=1`, disposable PostgreSQL guard, отдельный runtime login, S3 allowlist и локальные API/E2E origins. При любой отсутствующей/неверной настройке gate печатает только имена требований, завершается до запуска процессов и не показывает значения env.

При принятой конфигурации gate выполняет в порядке:

1. `npm test` (включая PostgreSQL/S3/API, потому что их флаги требуются gate-проверкой);
2. Playwright desktop + Chromium/WebKit mobile smoke;
3. TypeScript, ESLint и `next build`;
4. `git diff --check`.

Не устанавливайте `TWO_RELEASE_GATE_FULL=1`, пока оператор не подтвердил disposable PostgreSQL и отдельные S3 credentials/bucket. Текущая конфигурация проекта не должна получать эти флаги постоянно.

## Diagnostics и health endpoints

- `GET /api/health` остаётся liveness для Timeweb: HTTP 204, не зависит от БД, SMTP, S3 и Web Push.
- `GET /api/health/readiness` проверяет только критичный PostgreSQL `SELECT 1`; возвращает 204/503 без деталей.
- `POST /api/internal/service-diagnostics` требует отдельный bearer `SERVICE_DIAGNOSTICS_SECRET`; он проверяет DB SELECT, S3 `HeadBucket` и SMTP `verify()` без отправки писем и не выводит адреса, SQLSTATE, provider response или секреты.
- Диагностика сообщает `PASS`, `DEGRADED`, `FAIL`, `SKIP` или `NOT_CONFIGURED`, ограниченные категории и duration. Состояние supervisor и внешнего cleanup scheduler живёт в отдельных процессах, поэтому endpoint возвращает для них `SKIP`; используйте фиксированные operational logs для проверки этих запусков.

Не вызывайте защищённую diagnostics route во время обычной сборки или в CI. На production/staging это только операторская проверка после отдельного решения; диагностика не изменяет данные, но открывает сетевые соединения к настроенным сервисам.
