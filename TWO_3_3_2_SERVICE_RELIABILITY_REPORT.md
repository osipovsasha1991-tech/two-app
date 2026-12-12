# TWO 3.3.2 — Service Reliability & Integration Testing

> Актуальная проверка локального Integration Environment и полного E2E добавлена в конце отчёта. Она supersedes прежние отметки «интеграции не запускались» и «полный E2E не реализован».

## Итог

**Статус: NOT READY для полного тестового/production-релиза.** Локальные unit/source-проверки, сборка и browser smoke прошли. Полный PostgreSQL, S3 и API integration release gate намеренно не запускался: в окружении нет подтверждённой disposable PostgreSQL/S3-конфигурации и отдельного локального API fixture. Пропущенные интеграции не считаются успешными.

Работа выполнена в `codex/two-3-3-2-travel`. Production PostgreSQL, S3 и SMTP не использовались; SQL и миграции не запускались. SMTP-проверка работала только с локальным loopback-приёмником. Новых production-переменных в `.env.local` не задавали.

## Что проверено и изменено

### Тестовое покрытие

- Разделены unit/source проверки и реальные сервисные сценарии. Наличие SQL или фрагмента компонента в тесте само по себе не считается доказательством интеграции.
- PostgreSQL harness использует отдельные migration и runtime login, проверяет свойства runtime-роли, применяет очередь миграций с предыдущей версии `2026120918`, затем новые миграции, повторный запуск и пользовательские операции от имени runtime-роли.
- API smoke по-прежнему проверяет только локальные unauthenticated/Origin границы; он не заменяет сценарий двух зарегистрированных пользователей.
- Browser smoke проверяет публичную оболочку, Email-first форму, liveness, отсутствие горизонтальной прокрутки и изоляцию двух browser contexts. Это не полный сценарий пары и не доказательство изоляции PostgreSQL-сессий.

### Надёжность и диагностика

- Добавлены раздельные liveness (`/api/health`), readiness (`/api/health/readiness`) и закрытая service diagnostics (`POST /api/internal/service-diagnostics`). Readiness проверяет ограниченный `SELECT 1`; диагностика проверяет DB, S3 через `HeadBucket` и SMTP через `verify()` без отправки письма. Ответы содержат фиксированные статусы/категории и не включают исходные ошибки или адреса инфраструктуры.
- Проверка объектного хранилища и SMTP не равна успешной загрузке объекта или доставке письма. Очереди планировщика и cleanup находятся в отдельных процессах, поэтому диагностика помечает их `SKIP`.
- Расширены тесты supervisor: ожидание готовности, падение и перезапуск Next, single-flight планировщика, таймаут/отмена запроса, SIGINT/SIGTERM и безопасные логи.
- Добавлен локальный SMTP TCP sink. Интеграционный тест реально отправляет MIME-сообщение в loopback, проверяет русское тело, recipient allowlist и недоступный транспорт; наружу письмо не уходит.
- Добавлен Playwright smoke для desktop Chromium, мобильной эмуляции Chromium и WebKit. Найденная причина первого WebKit-сбоя — `upgrade-insecure-requests` переводила HTTP loopback-ресурсы тестового сервера на HTTPS. Теперь директива включается для HTTPS `APP_URL`, а локальный HTTP E2E её не получает; для некорректного/пустого адреса поведение остаётся fail-closed.
- Создан локальный release gate, который сначала требует явного разрешения и exact allowlist для disposable PostgreSQL, тестового S3 и localhost API/E2E. Без них прекращает работу до запуска тестов и подключений.
- Добавлен GitHub Actions workflow без deploy-шага: Node.js 22, disposable PostgreSQL service, ограниченные роли, статические проверки, PostgreSQL integration и браузерный smoke. Сам workflow в GitHub не запускался.

## Проверки

| Проверка | Результат |
| --- | --- |
| `npm.cmd test` | **319 прошли, 0 упали, 3 пропущены** из 322 тестов |
| `npx.cmd tsc --noEmit` | **PASS** |
| `npm.cmd run lint` | **PASS**, предупреждений после правки нет |
| `npm.cmd run build` | **PASS**, Next.js 16.5.0; сборка выполнена с локальными недействительными DB/SMTP/S3 endpoints |
| `npm.cmd run test:e2e` | **6 passed**: Chromium desktop, Chromium mobile emulation, WebKit mobile emulation |
| `npm.cmd run test:e2e:install` | **PASS**, Chromium и WebKit локальные browser binaries установлены |
| `git diff --check` | **PASS**; Git сообщил только о будущей нормализации LF/CRLF в двух прежних диагностических файлах |
| `node scripts/release-gate.mjs` без integration-конфигурации | **BLOCKED как задумано**; не запускал тесты и не подключался к сервисам |

Локальная машина использует Node.js 26.14.0, а не Linux Node.js 22. Поэтому Linux/Node 22 совместимость **подготовлена workflow-ом, но фактически не подтверждена**.

## Не выполнено / блокеры

1. **PostgreSQL integration не запускался.** На машине нет Docker/Podman и отсутствуют явные переменные disposable test DB. Нельзя подтвердить реальное применение очереди, `schema.sql` parity, ограничения runtime-role, RLS под двумя парами, конкурентные транзакции и воспроизведение SQLSTATE `42501`.
2. **S3 integration не запускался.** Не подключались к Timeweb S3 и не использовали удалённые credentials без отдельного подтверждения. Нет локального S3-совместимого сервиса; реальные lifecycle, приватность, ошибки и cleanup outbox остаются непроверенными.
3. **Полный двухпользовательский E2E не реализован и не пройден.** Нужны одновременно disposable PostgreSQL, локальный перехватываемый SMTP с проверяемыми ссылками и отдельный приватный тестовый S3. Сейчас E2E — только browser smoke; он не выполняет регистрацию, приглашение, загрузку фото/PDF, поездку, расход или уведомление.
4. **SMTP auth journey не проверен.** Loopback-тест подтвердил SMTP sender и кодирование русского MIME, но не проверял API регистрации, подтверждение/повторную отправку, восстановление пароля и одноразовость токенов.
5. **API smoke пропущен.** Для него нужен работающий локальный app, заданный только на `127.0.0.1`, с изолированной тестовой конфигурацией.
6. **Мобильные тесты эмулируются.** Физические iPhone 15 Pro Max и iPhone 16 Pro Max, PWA install, нижняя навигация при реальных safe-area и потеря сети не проверялись.
7. **GitHub Actions не запускался.** Требуется первый CI run на Linux Node.js 22; он должен подтвердить доступность образа PostgreSQL 19, привилегии CI мигратора и успешность реального PostgreSQL suite.

## Команды

Локальные проверки без внешних сервисов (из `C:\Two\web`):

```powershell
npm.cmd run test:unit
npm.cmd run test:integration:smtp
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
$env:TWO_E2E_APP_URL = 'http://127.0.0.1:39177'
npm.cmd run test:e2e
Remove-Item Env:TWO_E2E_APP_URL
git diff --check
```

PostgreSQL/S3/API commands существуют, но допустимы только после подтверждения отдельной одноразовой цели и точного allowlist. Полный gate запускается как `npm.cmd run release:gate`; без `TWO_RELEASE_GATE_FULL=1`, disposable DB, runtime-role, private test bucket и localhost app он должен отказать до любых подключений. Не задавайте production или staging application credentials как test target.

Linux equivalents: `npm run test:unit`, `npm run test:integration:smtp`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, `TWO_E2E_APP_URL=http://127.0.0.1:39177 npm run test:e2e`, `git diff --check`.

## Изменённые файлы

- `.github/workflows/ci.yml`
- `TWO_3_3_2_SERVICE_RELIABILITY_REPORT.md`
- `web/.env.example`, `web/.gitignore`, `web/README.md`, `web/docs/operations.md`, `web/docs/testing.md`
- `web/next.config.ts`, `web/package.json`, `web/package-lock.json`, `web/playwright.config.ts`
- `web/scripts/diagnose-production-photo-permissions.mjs`, `web/scripts/e2e-server.mjs`, `web/scripts/production-supervisor.mjs`, `web/scripts/release-gate-core.mjs`, `web/scripts/release-gate.mjs`
- `web/src/app/api/health/readiness/route.ts`, `web/src/app/api/internal/service-diagnostics/route.ts`
- `web/src/lib/mailer.ts`, `web/src/lib/object-storage.ts`, `web/src/lib/security-headers-core.mjs`, `web/src/lib/service-diagnostics-core.mjs`
- `web/tests/e2e-server.test.mjs`, `web/tests/e2e/app-shell.spec.ts`, `web/tests/helpers/smtp-sink.mjs`, `web/tests/integration/postgres.test.mjs`, `web/tests/integration/smtp.test.mjs`, `web/tests/production-photo-diagnostics.test.mjs`, `web/tests/production-supervisor.test.mjs`, `web/tests/release-gate.test.mjs`, `web/tests/security-core.test.mjs`, `web/tests/service-diagnostics.test.mjs`

Изменения в `web/scripts/diagnose-production-photo-permissions.mjs` и `web/tests/production-photo-diagnostics.test.mjs` уже находились в рабочей копии до начала этой задачи; они сохранены отдельным локальным коммитом. Reliability-изменения и этот отчёт зафиксированы отдельным локальным коммитом. Ветка после фиксации чистая. Push, merge и deployment не выполнялись.

---

## Актуальное дополнение: Local Integration Environment & Full E2E — 2026-12-12

Этот результат supersedes ограничения в предыдущем снимке отчёта. Полный локальный release gate теперь выполнен на реальных изолированных контейнерах. Production и Timeweb сервисы не использовались.

### Итог

**READY FOR LOCAL FUNCTIONAL TESTING. Не является подтверждением готовности production.** Вся проверяемая локальная очередь release gate завершилась успешно. Физические iPhone, удалённый Timeweb S3 и фактический запуск GitHub Actions остаются отдельными проверками.

### Стенд

Запущен внутренний Compose stack с фиксированными образами:

- PostgreSQL `19.0-alpine3.25`;
- приложение и test runner на Linux Node.js `22.24.0`;
- RustFS `1.0.7` как локальный приватный S3-compatible сервис;
- Mailpit `1.34.1`;
- Caddy `2.10.2` и локальный TLS;
- Playwright `1.66.0` (Chromium/WebKit).

Порты хоста ограничены loopback, внутренние сервисы находятся в отдельной Docker network. `.env.integration.local` содержит только эфемерные синтетические значения, игнорируется Git и не попадает в отчёт. Скриншоты находятся в `web/test-results/e2e-docker/` и не входят в Git.

### Результаты реальных локальных проверок

| Проверка | Результат |
| --- | --- |
| `npm.cmd run local:release-gate` | **PASS**: `up`, локальный S3 init, integrations, DB init, read-only state, app health, E2E |
| Compose `npm test` на Linux Node 22 | **340 PASS, 0 FAIL, 1 SKIP** из 341; пропущен только внешний Timeweb S3 test |
| PostgreSQL integration | **PASS**: применение и повторный запуск очереди, два независимых runtime-пользователя/пары, RLS/FORCE RLS, конкурентное членство, фото-метаданные/альбомы/календарные связи, уведомления и cleanup outbox |
| Повторная локальная инициализация | **PASS**: `applied=0 skipped=26`; существующая схема не пересоздавалась |
| Read-only состояние PostgreSQL | **PASS**: только локальная `two_local_test`, `migrationCount=26` |
| Локальная S3 integration | **PASS**: JPEG/PNG/WebP и HEIC/HEIF decode в Node 22, миниатюры, PDF, приватный доступ, read/overwrite/delete уникального объекта и отказ при недоступности сервиса |
| Mailpit и SMTP | **PASS**: перехват локальных auth-писем; проверены отправка/недоступность SMTP без реальных получателей |
| API smoke | **PASS**: unauthenticated boundaries, Origin/CSRF и session checks через только фиксированный локальный HTTPS origin |
| Playwright E2E | **12/12 PASS**: Chromium desktop, Chromium iPhone 15 Pro Max, WebKit iPhone 16 Pro Max и compact WebKit; полный двухпользовательский сценарий |
| Скриншоты E2E | **Сохранены**: `email-first-shell.png` и `two-user-flow-*.png` под `web/test-results/e2e-docker/` |
| `npm.cmd test` на Windows | **336 PASS, 0 FAIL, 0 cancelled, 5 SKIP** из 341; пропуски — только integration tests без включённого локального Compose |
| `npx.cmd tsc --noEmit` | **PASS** |
| `npm.cmd run lint` | **PASS** |
| `npm.cmd run build` | **PASS** с синтетическими process-only DB/SMTP/S3 endpoints; Next.js 16.5.0 |
| Linux Node 22 production build | **PASS** внутри `local:release-gate` |
| Supervisor / health | **PASS**: приложение поднялось в Node 22 контейнере; liveness и readiness ответили 204; после принудительного завершения локального Next child supervisor восстановил единственный healthy child; Docker stop/start завершился восстановлением healthy app |
| `git diff --check` | **PASS**; Git выводил только предупреждения о будущей нормализации LF/CRLF, whitespace errors отсутствуют |

`npm.cmd run db:local:state` использует только Compose database `two_local_test`. Система не подключалась к Timeweb, production PostgreSQL/S3/SMTP, staging `two_stage` и `default_db`.

### SQLSTATE 42501 и найденные дефекты

PostgreSQL integration действительно воспроизвёл `42501` при `INSERT ... ON CONFLICT (user_id) DO NOTHING` в скрытую политикой RLS строку `notification_user_queue`: обработчик пользователя не имеет права читать очередь, поэтому targeted conflict lookup конфликтует с FORCE RLS. API `src/app/api/notifications/push-subscription/route.ts` использует targetless `ON CONFLICT DO NOTHING`, не расширяя доступ runtime-role; регрессионный интеграционный тест проверяет и отказ targeted варианта, и безопасную идемпотентную запись. Отдельная реальная запись метаданных фотографии под ограниченной runtime-role проходит. Это подтверждает локальный путь, но не устанавливает фактическое состояние прав production и не доказывает первопричину старого production-события только из локального стенда.

При проверке обнаружились и исправлены:

- PostgreSQL `DATE`/`timestamptz` отдаются драйвером как `Date`, а календарь ожидал строки; это ломало виртуальные годовщины и сортировку событий. Нормализация date-only и timestamp исправлена и покрыта тестами.
- EXIF capture-date для `DateTimeOriginal` зависел от timezone процесса. Дата пересобирается из wall-clock частей и explicit EXIF offset, чтобы Linux и Windows выдавали одинаковый результат.
- Scheduler/diagnostics timeout tests могли отменяться Node test runner из-за `unref()`-таймера без других активных handles; тесты теперь явно удерживают event loop до проверки таймаута.
- Старые source assertions не учитывали разрешённую safe DB diagnostic и актуальные условия staging S3; они приведены к действующей конфигурации.
- Release-gate runner отказывался принимать собственный режим `release-gate`; режим добавлен в фиксированный allowlist. API smoke включён в Compose лишь для точного локального origin с подтверждением local-integration.
- Local notification test transport теперь разрешает фиксированное имя Compose service `push-sink`; тестовый sink не хранит payload и подтверждает только UUID delivery.

### Скриншоты

- `web/test-results/e2e-docker/.../email-first-shell.png` (четыре browser project);
- `web/test-results/e2e-docker/.../two-user-flow-chromium-desktop.png`;
- `web/test-results/e2e-docker/.../two-user-flow-chromium-iphone-15-pro-max.png`;
- `web/test-results/e2e-docker/.../two-user-flow-webkit-iphone-16-pro-max.png`;
- `web/test-results/e2e-docker/.../two-user-flow-webkit-compact-mobile.png`.

Промежуточные каталоги выдаются Playwright `testInfo.outputPath`; в контейнере они смонтированы в `web/test-results/e2e-docker/`. Все файлы локальные и игнорируются Git.

### Повторение проверок

Из `C:\Two\web`:

```powershell
npm.cmd run local:env
npm.cmd run local:release-gate
npm.cmd test
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
git diff --check
```

Обычный `npm test` вне Compose ожидаемо пропускает реальные локальные интеграции; для них используйте `npm.cmd run local:release-gate`. Для остановки без удаления локальных данных — `npm.cmd run local:stop`. `npm.cmd run local:reset` удаляет только именованные disposable тома после typed confirmation.

### Ограничения и оставшиеся действия

1. **Удалённый Timeweb S3 не проверялся:** внешний integration test пропущен намеренно. RustFS подтверждает протокол/код, но не права реальных credentials, CORS панели или provider behavior.
2. **Физические iPhone не проверялись:** Chromium/WebKit emulation не заменяет установку PWA, настоящие safe-area, push permission и автономный режим устройств.
3. **GitHub Actions workflow обновлён, но ещё не запускался в GitHub.** Локально выполнен тот же Docker Compose release gate.
4. **Production/staging не проверялись и не изменялись.** До production release остаются отдельные read-only проверки целевого окружения и согласованное применение релизной процедуры.

### Изменённые файлы

Локальный change set включает reliability и интеграционные изменения в следующих группах:

- CI/docs: `.github/workflows/ci.yml`, `web/docs/testing.md`, `web/.gitignore`, `web/.dockerignore`;
- локальная инфраструктура: `web/Dockerfile.local-integration`, `web/Dockerfile.local-playwright`, `web/docker-compose.integration.yml`, `web/docker/local/**`;
- тестовые DB/S3 runner: `web/database/schema.sql`, `web/database/migrations/2026121202_outbox_conflict_visibility.sql`, `web/scripts/local-*.mjs`, `web/src/lib/local-integration-config-core.mjs`;
- код и надёжность: `web/src/app/api/calendar/events/route.ts`, `web/src/app/api/couples/{milestones,photos,trips/items}/route.ts`, `web/src/app/api/home/summary/route.ts`, `web/src/app/api/notifications/push-subscription/route.ts`, `web/src/lib/{calendar-core.mjs,db-diagnostics-core.mjs,db.ts,image-diagnostics.mjs,image-validation.mjs,mailer.ts,notification-push-core.d.mts,notification-push-core.mjs,notification-worker.ts,object-storage.ts,storage-cleanup.ts}`;
- tests: `web/tests/db-diagnostics.test.mjs`, `web/tests/e2e/{app-shell.spec.ts,two-user-flow.spec.ts}`, `web/tests/image-diagnostics.test.mjs`, `web/tests/integration/{api-smoke.test.mjs,local-s3.test.mjs,mailpit.test.mjs,postgres.test.mjs}`, `web/tests/{local-baseline-core.test.mjs,local-integration-config.test.mjs,memories.test.mjs,notification-push.test.mjs,object-storage.test.mjs,photo-upload-privacy.test.mjs,production-supervisor.test.mjs,profile-calendar-core.test.mjs,security-core.test.mjs,service-diagnostics.test.mjs,travel-workflow.test.mjs}`;
- package/test setup: `web/package.json`, `web/playwright.config.ts`.

Секретные локальные env-файлы, резервные копии, приватные ключи, `.env.local`, `Pass/` и `test-results/` не добавлялись в Git. Change set зафиксирован локальным коммитом `cb61574` на ветке `codex/two-3-3-2-travel`; рабочая копия после коммита чистая. Push, merge и deployment не выполнялись.
