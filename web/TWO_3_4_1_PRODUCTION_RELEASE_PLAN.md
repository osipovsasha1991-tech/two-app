# TWO 3.4.1 · Порядок выпуска Messenger

14 декабря 2026 года. Готовим проверку, публикация требует отдельного решения. Ни одна команда ниже не является разрешением на изменение production. Сначала согласовать Git, доступ к сервисам, окно обслуживания и отдельно запись в БД. Остановиться при любом FAIL, неизвестной версии, неожиданном SHA или отсутствии подтверждения.

## Исходная точка

- База main 134d1d214f79c31eacc3d00d9696f68f0a03d1c3, [CI основной ветки](https://github.com/osipovsasha1991-tech/two-app/actions/runs/49242879992). Рабочая 3.3.3 в Timeweb закреплена за 966ab7f. Перед выпуском перепроверить SHA, команды и отсутствие автодеплоя.
- Изменения планировщика подготовлены в codex/two-3-4-1-storage-scheduler. Они не требуют дополнительных миграций.
- Timeweb App Platform, Linux Node.js 22, каталог web, npm ci, npm run build, порт 3000, GET /api/health → 204, штатно npm run start:production. Супервизор запускает Next.js и проверяет очередь уведомлений каждые 60 с. Миграции выполняются отдельно. Таймер очистки S3 выключен по умолчанию. Успех уведомлений не подтверждает доставку push или работоспособность Messenger.
- Проверить в [настройках веб-сервера Timeweb](https://timeweb.cloud/docs/apps/reverse-proxy) предел тела запроса и таймаут ответа. Для бронирований 20 MiB плюс multipart, ориентир 25 MiB и 120 с при допустимых настройках тарифа. Только маршрут загрузки вложения бронирования исключён из Next Proxy из-за буферизации 10 MiB. Авторизация и Origin остаются в обработчике. Чат отправляет файлы отдельными PUT с точным Content-Length до 8 MiB, XHR 90 с, чтение клиентом 30 с, S3 операция 20 с. Не рассчитывать на один multipart в 32 MiB. Проверить свободные память, место S3, нагрузку пула PostgreSQL (10 на экземпляр), HTTP 413/499/502/504 и отсутствие переписывания заголовков. HTTPS, microphone=(self), media-src self и blob. Не ослаблять CSP.

## 1. Git после разрешения владельца

Windows PowerShell 5.1. Выполнять блоки по отдельности. Если менялся main или появилась дополнительная разница кроме согласованных файлов, остановиться. Не выполнять force push. Сохранить SHA CI и релизного образа.

~~~powershell
Set-Location C:\Two\web
git status --short --branch
git fetch origin
if ($LASTEXITCODE -ne 0) { throw 'fetch' }
$branch = 'codex/two-3-4-1-storage-scheduler'
$sha = git rev-parse "origin/$branch"
if ($LASTEXITCODE -ne 0 -or $sha -ne (Read-Host 'Approved full SHA from successful CI')) { throw 'SHA' }
git merge-base --is-ancestor origin/main $sha
if ($LASTEXITCODE -ne 0) { throw 'not fast-forward' }
git diff --check origin/main $sha
if ($LASTEXITCODE -ne 0) { throw 'diff' }
function Wait-TwoReleaseCI([string]$Branch,[string]$Commit) {
  $run = gh run list --branch $Branch --commit $Commit --event push --limit 1 --json databaseId --jq '.[0].databaseId'
  if ($LASTEXITCODE -ne 0 -or $run -notmatch '^[0-9]+$') { throw 'Wait for CI registration and repeat Wait-TwoReleaseCI' }
  gh run watch $run --exit-status
  if ($LASTEXITCODE -ne 0) { throw 'CI' }
}
Wait-TwoReleaseCI $branch $sha
~~~

Только после зелёной ветки и подтверждения запрета автодеплоя.

~~~powershell
if (git status --porcelain) { throw 'dirty' }
git fetch origin
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/codex/two-3-4-1-storage-scheduler) -ne $sha -or (git rev-parse main) -ne (git rev-parse origin/main) -or (git rev-parse main) -ne '134d1d214f79c31eacc3d00d9696f68f0a03d1c3') { throw 'recheck refs' }
git switch main
if ($LASTEXITCODE -ne 0) { throw 'switch' }
git merge --ff-only $sha
if ($LASTEXITCODE -ne 0 -or (git rev-parse HEAD) -ne $sha) { throw 'merge' }
git push origin main
if ($LASTEXITCODE -ne 0) { throw 'main push' }
Wait-TwoReleaseCI 'main' $sha
~~~

## 2. Сохранность данных и ключей

Владелец создаёт и проверяет восстанавливаемую резервную копию PostgreSQL перед изменениями. Проверить дату, срок хранения и возможность восстановления в отдельную БД. Зафиксировать состояние приватного S3 и доступный механизм восстановления объектов. На время согласованного снимка остановить записи, включая внешнюю очистку. Копия БД не содержит тела файлов или KEK. Не откатывать рабочую БД к снимку автоматически. Это потеряет записи после снимка.

Создать независимый ключ на доверенном Windows без записи на диск или вывода значения. Выключить историю и синхронизацию буфера обмена, запись экрана и сторонние менеджеры буфера. Если это невозможно, генерировать 32 случайных байта в хранилище секретов с экспортом Base64URL без дополнения. Не использовать ключи Docker, тестов или VAPID.

~~~powershell
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
  $rng.GetBytes($bytes)
  $value = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
  if ($value.Length -ne 43) { throw 'key length' }
  Set-Clipboard -Value $value
  [void](Read-Host 'Save in protected vault as TWO production v1, paste in Timeweb secret field, then press Enter')
} finally {
  Set-Clipboard -Value ' '
  [Array]::Clear($bytes,0,$bytes.Length)
  $rng.Dispose()
  Remove-Variable value,bytes,rng -ErrorAction SilentlyContinue
}
~~~

Вторую зашифрованную копию каждой версии хранить независимо от приложения и БД. Проверить восстановление из копии сравнением в менеджере секретов. Не передавать значения через CLI, Git, NEXT_PUBLIC_*, логи и тикеты. Удаление переменной не гарантирует стирания строки из памяти, закрыть отдельный процесс.

- src/lib/messaging/crypto.mjs генерирует DEK 32 байта на диалог, оборачивает KEK с AAD диалога и версии. AES-256-GCM, IV 12 байт, тег 16 байт. В messaging.conversation_keys только обёртка и номер. Текст привязан к диалогу, сообщению, отправителю и порядку. Вложения используют HKDF-SHA256, отдельные контексты метаданных, превью и сегментов по 256 KiB. Сервер расшифровывает данные. Это серверное шифрование, не E2EE.
- Отсутствие или неверный формат активного KEK ломает операции с ключами. Корректный по формату чужой ключ пройдёт автономный тест, но не раскроет старые DEK. При подозрении выключить флаг, остановить записи, восстановить точные секреты по версиям, проверить старый диалог и старый файл после перезапуска. При полной утрате KEK соответствующие сообщения и файлы криптографически невосстановимы.
- Ротация в отдельное окно с остановкой всех писателей. Старый активный ключ перенести в TWO_MESSAGING_OLD_KEYS как JSON-словарь строковых номеров и секретов, сохранив все прежние. Задать новый уникальный KEK, увеличить TWO_MESSAGING_KEY_VERSION, проверить config и перезапустить все экземпляры согласованно. Новая версия оборачивает ключи новых диалогов. Старые автоматически не переоборачиваются. Не удалять старые ключи. Для перехода назад после записи новой версией сохранить обе версии и не понижать активную.

## 3. Переменные Timeweb

Значения секретов задаются только в панели. Сохранить работающие настройки 3.3.3. Не копировать .env.local или Compose.

| Имена | Требование |
|---|---|
| NODE_ENV, PORT, APP_URL | production, 3000, действующий https://only-two.ru или https://www.only-two.ru с каноническим редиректом |
| TWO_DEPLOYMENT_ENV | отсутствует или production |
| TWO_MESSAGING_ENABLED | явно 0 до приёмки, затем 1. Не NEXT_PUBLIC |
| TWO_MESSAGING_KEK, TWO_MESSAGING_KEY_VERSION, TWO_MESSAGING_OLD_KEYS | секрет 43 символа, 1, при первом запуске отсутствует или {} |
| DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD | подтверждённый DNS Wise Dunnock, 5432, default_db, фактическая роль и пароль. TLS с certs/root.crt |
| PRODUCTION_DB_TARGETS, NONPRODUCTION_DB_ALLOWLIST | реальный JSON-массив объектов host, port, database. Второй отсутствует или [] либо строго непересекающийся список |
| S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY | https://s3.twcstorage.ru без завершающего слеша, ru-1, two-photos, только ключи two-app-storage |
| STORAGE_CLEANUP_SECRET | отдельный существующий секрет, 32–512 печатных ASCII-символов без пробелов. Не переиспользовать ключ уведомлений |
| TWO_STORAGE_CLEANUP_ENABLED | 0 при выпуске, отсутствие также выключает таймер. Только 1 включает после согласования |
| NOTIFICATION_WORKER_SECRET, NOTIFICATION_SUBSCRIPTION_SECRET, WEB_PUSH_VAPID_PUBLIC_KEY, WEB_PUSH_VAPID_PRIVATE_KEY, WEB_PUSH_CONTACT | сохранить действующие пять переменных supervisor |
| SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD | оставить штатные, без sandbox |
| TRUST_PROXY_IP_HEADER, SERVICE_DIAGNOSTICS_SECRET | сохранить текущие параметры при использовании, для Messenger новых значений нет |

Запрещены локальные и тестовые режимы, подмена push, тестовые реквизиты, постоянные ALLOW_* и любые публичные переменные для ключей. Отдельно проверить в панели, что это не тестовые секреты. Скрипт не может доказать происхождение ключей. Операторские PRODUCTION_OPERATION_DB_HOST/PORT/NAME и PRODUCTION_MIGRATIONS_DB_HOST/PORT/NAME задаются в консоли независимо от DB_*. Не копировать их из фактической цели автоматически.

## 4. Хранилище и очистка

Приватный two-photos без публичной раздачи. Проверить в панели чтение, запись и удаление только нужного бакета, доступ к префиксу messaging/, отсутствие автоматического удаления связанных файлов, квоту и свободное место. Клиенту доступны только авторизованные пути /api/messaging, ответы private, no-store. Сервер записывает application/octet-stream в messaging/{uuid}/body и /thumb. Для чата браузер не требует прямого CORS к S3. Не менять существующий CORS фотографий.

Внешний тест записи допустим только с отдельными тестовыми ключами и бакетом. В отдельном PowerShell 5.1 без production-переменных использовать тест, который не обращается к рабочему бакету. Запускать только по согласованию.

~~~powershell
Set-Location C:\Two\web
function Set-TwoTemporarySecret([string]$Name) {
  $s = Read-Host $Name -AsSecureString
  $p = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Environment]::SetEnvironmentVariable($Name,[Runtime.InteropServices.Marshal]::PtrToStringBSTR($p),'Process') }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p); $s.Dispose() }
}
try {
  $env:TWO_TEST_S3_ENDPOINT='https://s3.twcstorage.ru'
  $env:TWO_TEST_S3_REGION='ru-1'
  $env:TWO_TEST_S3_BUCKET='two-test-integration'
  $env:TWO_TEST_S3_ALLOWLIST='[{"endpoint":"https://s3.twcstorage.ru","region":"ru-1","bucket":"two-test-integration"}]'
  Set-TwoTemporarySecret TWO_TEST_S3_ACCESS_KEY_ID
  Set-TwoTemporarySecret TWO_TEST_S3_SECRET_ACCESS_KEY
  $env:TWO_ENABLE_S3_INTEGRATION_TESTS='1'
  npm.cmd run test:integration:s3 *> $null
  if ($LASTEXITCODE -ne 0) { throw 'External test bucket failed' }
  Write-Output 'PASS test bucket'
} finally {
  Remove-Item Env:TWO_TEST_S3_*,Env:TWO_ENABLE_S3_INTEGRATION_TESTS -ErrorAction SilentlyContinue
}
~~~

До 10 файлов, 8 MiB каждый, суммарно 32 MiB на сообщение, 512 MiB по отправителю, видео и голос до 600 секунд. Проверять повтор по тому же client_message_id, отсутствие дублей и восстановление после потери связи. Уникальность пары отправитель/идентификатор в пределах диалога. pending и ready истекают через час, linked без срока. Отмена и удаление переводят файл в discard. У чата собственная очередь в messaging.files, не общий object_storage_deletions. При включённом флаге обработчик забирает до 10 истёкших строк с FOR UPDATE SKIP LOCKED, удаляет превью и тело, сохраняет попытку с увеличением задержки при ошибке. Проверить фактический запуск и retrying=0 без вывода заголовков. При выключении флага очистка чата приостановлена. Не выполнять ручное массовое удаление.

### Автоматическая очистка

Следовать [инструкции с read-only SQL и диагностикой](docs/operations.md#очистка-s3-outbox). До первого запуска на новой схеме в maintenance выполнить проверку агрегатов, отдельно проверить давние задания и отсутствие дублирующих внешних расписаний. Сначала оставить TWO_STORAGE_CLEANUP_ENABLED=0. Этот флаг не отключает обычные вызовы очистки из приложения и ручной защищённый endpoint. TWO_MESSAGING_ENABLED=0 исключает файлы чата из обеих форм обработки.

После проверки очереди, S3, выхода всех старых реплик и отдельного решения владельца установить TWO_STORAGE_CLEANUP_ENABLED=1 и перезапустить npm run start:production. В maintenance таймеров нет. После health 204 первый запуск сразу, далее раз в 300 с. Проверить минимум два сообщения [storage-cleanup-scheduler] tick result=PASS status=200 и динамику очереди. При FAIL category=retrying проверить S3, политику удаления и задержки повторов. При повторных сбоях вернуть 0, перезапустить и не очищать строки вручную. Не публиковать секрет и не запускать внешний cron параллельно.

## 5. Окно выпуска и read-only preflight

Владелец фиксирует предыдущую ревизию, подтверждает бэкап, секреты и отсутствие автодеплоя. В существующем приложении выбрать утверждённый новый SHA, временно поставить npm run maintenance и TWO_MESSAGING_ENABLED=0. Дождаться 204 на /api/health и 503 на / и API со всех реплик. Убедиться, что старая версия больше не пишет. Получить окончательный согласованный снимок перед DDL. Не применять миграции из работающего старого контейнера. Если контейнер не содержит исходников scripts, src/lib/messaging, database/migrations, certs/root.crt и production-зависимостей, остановиться.

Проверка с Windows PowerShell 5.1 после разрешения на обращение к сайту.

~~~powershell
curl.exe -sS -o NUL -w "%{http_code}" https://only-two.ru/api/health
curl.exe -sS -o NUL -w "%{http_code}" https://only-two.ru/
~~~

Команды ниже предназначены для Linux-консоли Timeweb из каталога web. PowerShell на компьютере для рабочих подключений не используется. Не включать трассировку shell. Вставлять по одному блоку в одной сессии. Подтвердить DNS независимо в панели Wise Dunnock перед вводом, сверить роль и базу. Если сессия закрылась, повторить определение функций. Перед каждым шагом требуется успешный предыдущий результат.

~~~sh
set +x
node -v
test -f scripts/messenger-preflight.mjs && test -r certs/root.crt && test -f scripts/migrate.mjs && echo 'Files OK'
printf 'Confirmed production DNS from panel: '
read -r RELEASE_HOST
two_read() (
  set -eu
  test -n "$RELEASE_HOST"
  export NODE_ENV=production ALLOW_PRODUCTION_READONLY_PREFLIGHT=1
  export PRODUCTION_OPERATION_DB_HOST="$RELEASE_HOST" PRODUCTION_OPERATION_DB_PORT=5432 PRODUCTION_OPERATION_DB_NAME=default_db
  case "$1" in
    standard) npm run db:preflight:production ;;
    config|before|after|s3) node scripts/messenger-preflight.mjs "$1" ;;
    *) exit 2 ;;
  esac
)
two_read config
~~~

config не открывает сетевых соединений. Проверяет основной guard production, отсутствие флагов записи, выключенное состояние чата, конфигурацию supervisor, ключи AES в памяти, S3 и 29 файлов с SHA-256 трёх новых SQL после нормализации LF. Проверка не доказывает соответствие ключа старым данным.

Только после разрешения на read-only доступ. Запускать с фактической конфигурацией приложения. Для подтверждённой ранее единой роли gen_user проверяются одновременно права установки и работы. Если роли разделены, не считать права владельца доказательством для runtime. Стандартная проверка и before требуют миграционной роли. after требует чтения журнала и прав runtime. При разделении и закрытом журнале остановиться, организовать отдельную сверку DBA, не выдавать приложению права владельца или чтение журнала ради проверки.

~~~sh
two_read standard && two_read before
~~~

Ожидаются 26 записей по 2026121202_outbox_conflict_visibility.sql, нет пропусков или чужих записей, pending ровно три имени из таблицы ниже. before требует пустой области messaging, отсутствия membership_id и триггера, владения couple_members, TRIGGER, CREATE базы для схемы, доступа к функциям, отсутствия SUPERUSER/BYPASSRLS, активного TLS и read-only. Проверки не берут блокировку миграций, не запускают DDL и не читают сообщения. Таймаут SQL 8 с у дополнительной проверки. Если запрет CREATE, конфликт имён, неизвестные миграции, частичное состояние или иная роль, остановиться. Уточнить с DBA, не расширять права автоматически.

Отдельно после разрешения на запрос к рабочему S3.

~~~sh
two_read s3
~~~

Только подписанный HeadBucket на two-photos. Нет ListObjects, загрузки, скачивания или удаления. Отказ, включая 403 при отсутствии ListBucket, требует проверки политики владельцем. Не расширять права вслепую. Успех не доказывает приватность, PutObject/GetObject/DeleteObject, квоту, корректность шифрования или содержимое бакета. Их сверить с политикой и результатами изолированной проверки.

## 6. Миграции только после отдельного решения

| Версия | Изменение и контроль |
|---|---|
| 2026121301_messaging_membership.sql | UUID membership_id NOT NULL UNIQUE с gen_random_uuid() для существующих и новых строк public.couple_members. CREATE SCHEMA messaging, отзыв PUBLIC, conversations, conversation_members, conversation_settings, одна активная переписка на пару, индексы обоих участников, BEFORE-триггер смены членства. Volatile DEFAULT и UNIQUE требуют эксклюзивной блокировки, переписывания таблицы, места и WAL. |
| 2026121302_messaging_envelopes.sql | conversation_keys и messages, FK, проверки размеров, уникальные nonce, seq и повторная отправка, unread_range. |
| 2026121303_rich_messaging.sql | revision, reply_id, version, changed, deleted, has_files, составной FK ответа в диалоге, check_change, actions и files с ограничениями состояний, позиций, размеров и ссылок, индексы изменений, ответов, закрепления, действий, очистки и квот. |

Все семь таблиц с ENABLE и FORCE RLS, 20 политик. Разрешение активного чата требует двух исходных membership_id и контекста пользователя и пары. При выходе триггер под транзакционной блокировкой закрывает текущий диалог. История остаётся исходным участникам, новый состав получает новые идентификаторы. Нет удаления существующих строк в ходе установки, DROP или TRUNCATE. Упоминания DELETE в политиках, триггерах и GRANT не удаляют данные при установке. Сами SQL не предназначены для повторного прямого выполнения. GRANT для two_test_runtime ограничен локальными ролью и БД. Владельцу объектов не нужны дополнительные GRANT, FORCE RLS обязательна. Не включать приложение под superuser.

Только в maintenance и после отдельного подтверждения записи. Консоль Linux. Выполнить один раз. Не сохранять разрешение в панели.

~~~sh
two_read standard && two_read before && (
  set -eu
  test -n "$RELEASE_HOST"
  export NODE_ENV=production
  export PRODUCTION_MIGRATIONS_DB_HOST="$RELEASE_HOST" PRODUCTION_MIGRATIONS_DB_PORT=5432 PRODUCTION_MIGRATIONS_DB_NAME=default_db
  ALLOW_PRODUCTION_MIGRATIONS=1 npm run db:migrate:production
)
~~~

Ожидается skipped 26, applied 3. Серийная очередь под advisory lock одного клиента. Для каждого файла BEGIN, журнал, проверка версии, SQL, запись версии и COMMIT. При ошибке ROLLBACK текущей версии, прежние COMMIT сохраняются. При разрыве на COMMIT состояние определять только повторным чтением журнала. Не повторять автоматически.

~~~sh
two_read standard && two_read after
~~~

Требуются 29, pending 0, PASS всех этапов, включая membership, семь таблиц, политики и индексы. Проверяются ожидаемые имена, активность двух триггеров, PK, валидность существующих индексов и ограничений, права SELECT/INSERT, используемых UPDATE по столбцам и DELETE для actions/files. Каталоги не доказывают точные тела функций, доступность всех пользовательских строк или эквивалентность произвольно изменённых политик. При 27/28 оставить maintenance, выполнить two_read standard, проверить непрерывный префикс, объекты и причину с DBA. before намеренно откажет. Только после нового согласования повторить блок в скобках с теми же тремя PRODUCTION_MIGRATIONS_DB_* и флагом. Не корректировать журнал вручную.

## 7. Штатный запуск

Вернуть npm run start:production на том же SHA с TWO_MESSAGING_ENABLED=0. Проверить через HTTPS на каноническом домене без cookie.

~~~powershell
$base = 'https://only-two.ru'
foreach ($path in @('/api/health','/api/messaging/conversations')) {
  curl.exe -sS -o NUL -w "%{http_code}" ($base+$path)
}
~~~

Сначала 204 и 404. С действующей сессией проверить отсутствие чата, работу входа, главной, календаря, фотографий, путешествий и чтения уже существующего документа, отсутствие 5xx и SQLSTATE. Повторить two_read config и two_read after в новом контейнере с заново определённой функцией. Убедиться, что резервная копия KEK соответствует секрету. Подтвердить policy S3 и результаты локальной проверки ciphertext и проверки отдельного бакета. Без включения флага запись из приложения невозможна. Не делать пробных записей в production S3.

После решения владельца выставить TWO_MESSAGING_ENABLED=1, перезапустить все экземпляры. Флаг общий для всех, отдельного режима одной пары нет. Обновить PWA. Повторить HTTP-проверку, теперь 204 и 401. Получить отдельное согласие на реальную переписку пары. Проверить с двух аккаунтов открытие через коллекцию, одно текстовое сообщение, получение, прочтение, повторное открытие и расшифровку после входа. Убедиться в отсутствии дублей при повторном открытии и недоступности чужой истории. Не создавать искусственные загрузки в рабочем S3. Проверку реальных вложений оставить штатному использованию владельцем. Контролировать 401/403/413/5xx, ошибки GCM и SQL, время ответа, загрузку пула, S3 и состояние отдельного планировщика очистки. Не логировать тексты, ключи, cookie, имена документов, URL или тела ответов. Расширенная приёмка описана в TWO_3_4_1_RICH_MESSAGING_REPORT.md.

## 8. Возврат без обратных миграций

1. При ошибках включения немедленно вернуть TWO_MESSAGING_ENABLED=0 на всех экземплярах. Повторить проверки 204/404. Сохранить ключи всех версий, тома, БД и приватное хранилище. Вернуть TWO_STORAGE_CLEANUP_ENABLED=0 и приостановить внешние вызовы на время аварии. Если остальное работает, предпочтительно оставить новый код с выключенным чатом.
2. Если необходим возврат к 3.3.3, перейти в maintenance, исключить параллельные версии и дождаться окончания активных операций. Сохранить данные после обновления. Выбрать записанный рабочий SHA из Timeweb, npm run start:production, прежние настройки и флаг 0. Не откатывать Git main, не запускать старый migration runner или старый preflight на расширенной схеме. Старый журнал не знает последних трёх файлов.
3. Старые INSERT в create и join перечисляют столбцы, новый UUID получает default. Триггер продолжит закрывать историю при удалении участника даже со старым кодом. Старая версия не обслуживает очередь файлов чата, не показывает переписки, лишена новых блокировок join/leave и обработки выхода партнёра. Не обещать эквивалентность конкурентных сценариев. До возврата проверить критические операции на копии. Если неисправен сам триггер, возврат кода его не исправит. Оставить maintenance и согласовать прямое исправление.
4. Проверить health, авторизацию, главную, фотографии, календарь и работу старого планировщика. Не удалять таблицы, сообщения, объекты, версии журнала, ключи или очередь. После устранения причины вновь проверить 29 версий новым инструментом и включать чат только с доступными KEK. Не считать возврат кода восстановлением потерянного ключа или повреждённой БД.

## 9. Протокол локальной репетиции 14.12.2026

- Чистый проект Docker, Linux Node.js 22.24.0, PostgreSQL 19, синтетические данные, RustFS, Mailpit. Next typegen, tsc --noEmit, ESLint, npm run build прошли. local:release-gate прошёл, 361 PASS, 0 FAIL, 1 SKIP (внешний Timeweb S3), отдельно API 2/2 и Playwright 28/28 за 10,4 минуты с retries=0. Включены Chromium desktop, Chromium iPhone 15 Pro Max, WebKit iPhone 16 Pro Max и компактный WebKit. Физический iPhone проверял владелец на исходном кандидате.
- Четыре новых теста проверили ключи, точность журнала, отказ до подключения и ROLLBACK. На синтетических переменных CLI config прошёл, неверный бакет, БД и включённый флаг отклонены до сети. Внешний HeadBucket не выполнялся. Проверка файлов Git по путям и характерным сигнатурам не выявила новых реальных секретов. Тестовые фикстуры и локальные заглушки не использовать в панели. Это не подтверждает содержимое панели или отсутствие произвольных секретов во всей истории.
- Вторая локальная БД инициализирована кодом 966ab7f до 26. Проверка before прошла, общий runner под lock применил 3, пропустил 26, повторно применил 0 и пропустил 29. Проверка after прошла. Локальная входная роль диагностики — тестовый migrator с принудительной RLS. Отдельная runtime-роль проверена сценариями приложения. Изолированная репетиция потребовала LF для shell-файлов, отдельной подсети Docker и подключения новой версии scripts/database к тестовому контейнеру. Рабочие volumes не сбрасывались.
- На 29 миграциях код 966ab7f прошёл Caddy HTTPS 204, smoke 2/2 и Chromium desktop two-user-flow 1/1 (2,4 минуты). Проверены регистрация, пара, медиа, поездки, уведомления и сохранение. База была синтетической, не копией production. Не проверены реальные размеры блокировок и WAL, откат с действующими переписками и конкурентный выход на старой версии.
- Решение о запуске принимает владелец после проверки CI окончательного SHA, резервирования, прав реальной роли, восстановления KEK, лимитов, закрытости хранилища и отсутствия дублирующего внешнего расписания. Никаких подключений к промышленным сервисам в ходе подготовки не было.
