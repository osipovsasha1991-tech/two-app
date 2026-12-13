# TWO · карта Web → iOS

Снимок продукта — `1fb5b3e`, база нативной разработки — `3a1cfc0`. Источники проверки — `web/src/app/space`, экраны auth, setup, join, `web/src/app/api/**/route.ts`, валидаторы в `web/src/lib`. Пути ниже имеют общий префикс `/api/`. Указаны имена полей сетевого формата, в том числе смешение snake_case и camelCase. Таблица описывает сервер. Объём фактического переноса оценивается отдельно.

## Сценарии, права и состояния

| Экран Web | Вход и действия | Границы и ошибки |
| --- | --- | --- |
| /, /auth | Ввод email, проверка, регистрация, вход, повтор письма, забытый пароль | Анонимный пользователь. Некорректный ввод, неподтверждённая почта, 401, 429. Не раскрывать факт доставки письма |
| /auth/verify-email, /auth/reset-password | Одноразовая ссылка, подтверждение, новый пароль | Проверять домен и формат. Истёкшие и использованные ссылки требуют нового письма |
| /setup, /join/[token] | Новая пара, код, приглашение по ссылке, возвращение после входа | Авторизация, существующее членство, истёкший код, заполненная пара, конфликт |
| /space · home | Обложка, срок отношений или срок в TWO, события, планы, задачи, поездка, расходы, годовщины, недавние фото, желания и подсказки | Персональная сводка, допустим частичный ответ errors. У скрытых разделов нет замещающих данных |
| calendar | Месяц и день, отдельное событие, серия, исключение, будущие повторы, напоминание, место, ссылка, связанная запись или фото | У личных событий редактирует автор, у общих действует canEdit. Автоматические события изменяются в источнике. Проверять часовой пояс, границы и конфликты |
| memories | Записи-воспоминания, фото, альбом, путешествие, поиск, подборка, избранное, загрузка, просмотр, подпись, привязки и удаление | private доступно владельцу. Для публикации нужно явное согласие. Учитывать исчерпание курсора, истечение подписи и отказ проверки файла |
| collection | Рецепты, покупки, задачи, путешествия, финансы, места, заметки, ссылки, цели, привычки, идеи свиданий, медиа | Доступ участникам пары. Разные схемы details. Нельзя считать ошибку загрузки пустым списком |
| collection · trips | Маршрут, места, брони, вложения, багаж, задачи, альбом, бюджет, архив | Контроль дат поездки, принадлежности вложений, связанных записей и валют |
| collection · finance | Периоды и поездки, расходы, распределение, балансы, расчёты, бюджеты | Только участники. Проверять точность денег, доли, валюты, запрет самоперевода. Итоги даёт сервер |
| profile · Основное, Предпочтения, Желания, Мы | Свой профиль, доступные поля партнёра, анкета, видимость, фото желаний, сюрпризы, особые даты, дети, приглашения | Данные партнёра ограничены выдачей. Нельзя менять чужую анкету. Скрытые сюрпризы не показывать получателю |
| profile · настройки | Пароль, название, обложка, выход из пары, закрытие последнего пространства, logout | Название, обложка и приглашения только владельцу. Передача роли на сервере. Самостоятельного исключения партнёра нет |
| Центр уведомлений | Непрочитанные, открытие назначения, прочтение, тихие часы и категории | Только свой аккаунт. Сервер Web Push не принимает APNs-токен |

## Карта методов и DTO

В колонке прав «свой» означает авторизованный аккаунт, «пара» означает проверенное сервером членство. У всех изменяющих запросов контролируется Origin. Для удаления ключи обычно в query. Поля конкретных действий опускаются, если они не относятся к выбранному типу объекта.

| Путь | HTTP | Ввод → ответ | Доступ |
| --- | --- | --- | --- |
| auth/check-email | POST | email → accountExists | публичный с лимитом |
| auth/register | POST | email, password, displayName, next → подтверждение приёма | публичный |
| auth/resend-verification | POST | email, next → сообщение | публичный |
| auth/verify-email | GET POST | GET переводит на экран, POST token → success и Set-Cookie | одноразовая ссылка |
| auth/login | POST | email, password → success и Set-Cookie, возможен emailVerificationRequired | публичный |
| auth/forgot-password | POST | email → нейтральное сообщение | публичный |
| auth/reset-password | POST | token, password → success | одноразовая ссылка |
| auth/change-password | POST | currentPassword, newPassword → success, отзыв других сеансов | свой |
| auth/me | GET | user {id,email,display_name,avatar_url} либо 401 | свой |
| auth/logout | POST | без тела → success, удаление cookie | текущий сеанс |
| couples/create | POST | name → success | свободный аккаунт |
| couples/join | POST | code либо token → success | свободный аккаунт |
| couples/invite | GET POST DELETE | active, expiresAt / code, link, expiresInDays / success | владелец |
| couples/mine | GET PATCH | couple {id,name,role,created_at,coverPhotoUrl}, members [{user_id,display_name,avatar_url,role}]. Переименование name либо set_cover + photoId | свой, PATCH владелец |
| couples/leave | POST | confirmSoloSpaceDeletion → spaceDeleted, ownershipTransferred | участник, явное подтверждение последнего |
| home/summary | GET | X-Two-Time-Zone → couple, daysTogether, daysInTwo, daysFromRelationshipStart, relationshipDuration, nextEvents, nextTrip, nextTasks, partnerWishlist, suggestions, financeOverview, recentMemories, onThisDay, errors | свой |
| calendar/events | GET POST PATCH DELETE | from,to ISO до 400 суток → events [{id,occurrenceId,occurrenceStart,occurrenceEnd,seriesOccurrenceStart,title,description,scope,visibility,category,startsAt,endsAt,allDay,timeZone,location,url,reminders,recurrence,exceptions,canEdit,automatic}]. editScope, splitAt, splitDate. DELETE id, scope, occurrenceStart, occurrenceDate | свой или пара |
| couples/milestones | GET POST PATCH DELETE | dates [{kind,title,eventDate,showOnHome,showInCalendar,sensitive}], children [{display_name,birthday,show_in_calendar}]. Запись date либо action child. DELETE id,type | пара |
| couples/entries | GET POST PATCH DELETE | kind, category → entries, habitCompletions. Поля id, kind, title, description, url, startsAt, completed, collectionCategory, details, createCalendarEvent, timeZone. DELETE id,kind | пара |
| couples/shopping-lists | GET POST PATCH DELETE | name, id → lists, list, itemCount, purchasedCount | пара |
| couples/task-lists | GET POST PATCH DELETE | name, id → lists, list, taskCount, completedCount | пара |
| couples/albums | GET POST PATCH DELETE | title, description, startsOn, endsOn, visibility, calendarEventId, tripId, coverPhotoId → albums или album с isMine, photoCount и coverUrl | видимые альбомы |
| couples/photos | GET POST PATCH DELETE | cursor, scope, albumId, tripId, tripOnly, month, q, favorite → photos, nextCursor. id, visibility, isMine, caption, takenAt, url, thumbnailUrl, albumIds, tripIds, calendarLinks, entryId, isFavorite. upload/complete/cancel, move, album-link, visibility | пара с проверкой приватности |
| couples/photos/[id] | GET | вариант изображения, download → байты либо временный redirect | по правам фото |
| couples/trips | GET POST PATCH DELETE | title,country,cities,description,startsOn,endsOn,status и archive/restore → trips, itinerary, bookings, packing, tasks | пара |
| couples/trips/items | POST PATCH DELETE | type itinerary/booking/packing/task, tripId, id, поля типа → item или task. DELETE type,tripId,id | пара |
| couples/trips/bookings/[bookingId]/attachments | GET POST | multipart file → attachments [{id,fileName,contentType,byteSize,createdAt}] либо attachment | пара |
| couples/trips/attachments/[attachmentId] | GET DELETE | download → бинарное вложение либо success | пара |
| couples/finance | GET POST PATCH DELETE | period month/year/all, tripId → members, expenses, settlements, balances, spending, budgets, categories, bounds. kind expense/settlement/budget, id, сумма и параметры долей | пара |
| profile | GET PATCH | profile {id,displayName,birthday,birthdayVisibility,gender,city,avatarUrl} | свой |
| profile/avatar | GET POST DELETE | userId или upload/complete/cancel с contentType,id → байты либо подписанная форма | свой, чтение разрешённых |
| profile/preferences | GET POST PATCH DELETE | categoryKey, categoryLabel, answer, visibility → preferences с isMine | свои и открытые партнёра |
| profile/wishlist | GET POST PATCH DELETE | title, description, url, price, currency, category, priority, visibility, status → items с isMine и imageUrl | свои и открытые партнёра |
| profile/wishlist/image | GET POST DELETE | itemId, upload/complete/cancel → файл или подписанная форма | видимое желание, изменение автором |
| profile/wishlist/surprises | GET POST DELETE | itemId → plannedItemIds либо planned | личное планирование для партнёра |
| notifications | GET POST | limit → notifications, unreadCount, settings. read с id, read-all, settings с переключателями, timeZone, quietHoursStart/End | свой |
| notifications/push-subscription | GET POST DELETE | VAPID, subscription, endpoint | только браузер |
| health | GET HEAD | проверка доступности | публичный |
| health/readiness | GET | проверка зависимостей | служебный |
| internal/notification-delivery | POST | запуск доставки | серверный worker |
| internal/service-diagnostics | POST | проверки служб | серверный |
| internal/storage-cleanup | POST | очистка хранилища | серверный |
| auth/delete-account | GET POST | available, days → confirm, currentPassword, days → 202 accepted | только в 3a1cfc0, отсутствует в 1fb5b3e |

Обработчики записей включают move, toggle-checklist, toggle-habit-completion, rate-media, transfer-ingredients, clear-shopping-completed, schedule-calendar и unlink-calendar. Типы kind — plan, memory, collection, note, goal и habit. Для collection есть рецепт с ingredients, steps и servings, покупка с количеством и списком, задача со сроком, назначением и checklist, место с адресом, ссылка, идея и медиа. Исторические travel, goal, custom и other могут присутствовать в данных, отдельные разделы путешествий и целей используют специализированные контракты.

Для всех DTO возможны неизвестные поля. 400/422 требуют исправить ввод, 401 — повторно войти после различения Basic и прикладной сессии, 403 — проверить права, 404/409 — актуализировать объект, 413/415 — проверить файл, 429 — прекратить повторы, 5xx и ошибки транспорта — показать состояние недоступности. Не повторять мутации без подтверждения результата.

## Фактическое покрытие нативным кодом

Повторная сверка main `f8acbe8` и параллельного снимка `966ab7f` не выявила новых изменений в web/src относительно первоначального аудита. Основной worktree не изменялся при этой проверке.

Оценка относится к исходникам. За каждую из 28 групп начисляется 2 балла, когда есть основной сквозной путь в коде, 1 балл при существенных пропусках и 0 при отсутствии рабочего пути. Все группы равновесны. В таблице отмечены основные ограничения, а не исчерпывающий список расхождений. Отдельные сервисы iOS, служебные API, экспериментальная заявка на удаление и особенности установки PWA в знаменатель не входят.

| Группа | Компоненты Swift | Покрытие и пробелы | Баллы |
| --- | --- | --- | ---: |
| Вход, выход, пароль | Access, Store | Сеанс, просрочка, локальный сброс, смена пароля | 2 |
| Регистрация, письмо и восстановление | Access, Incoming | Проверка email, отправка и повтор, подтверждение, новый пароль | 2 |
| Создание и вступление | Setup | Название, код и приглашение, сохранение next при подтверждении | 2 |
| Управление парой | PairScreen | Название и обложка, инвайт и отзыв, выход, отдельное подтверждение последнего участника | 2 |
| Главная | Home | Обложка, дни, задачи, фото, планы, переходы. Неполные подборки и статистика активности | 1 |
| Планы и воспоминания | Entries | Чтение, добавление, изменение, завершение, удаление и сортировка | 2 |
| Календарь | CalendarScreen | День, список, создание, правка, удаление. Нет всех индикаторов, представлений и фильтров веб-календаря | 1 |
| Повторы и исключения | EventEditor | Вся серия, один повтор и будущие события. Не перенесены все способы управления исключениями | 1 |
| Время, видимость и напоминания | Event, EventEditor | Часовые пояса, весь день, многодневность, личное и общее, набор минут | 2 |
| Загрузка и просмотр фото | PhotoUploader, PhotoViewer | PhotosUI, камера, выбор нескольких кадров, просмотр и масштаб, подпись, дата, удаление | 2 |
| Поиск и доступ к фото | Gallery | Курсор, видимость, согласие, избранное, поиск. Нет части фильтров и поиска по далёкому deep link вне загруженных страниц | 1 |
| Альбомы и связи | Gallery, TripDetail | Создание, даты, обложка, порядок, поездка, событие при загрузке. Неполное управление всеми связями существующих кадров | 1 |
| Рецепты | EntryEditor, Transfer | Ингредиенты, шаги, фото, перенос в покупки. Нет всех инструментов пересчёта и режима готовки | 1 |
| Покупки | Entries, ListManager | Списки, количество, цены и отметки. Неполные группировка и итоги | 1 |
| Задачи | Entries, ListManager | Списки, назначение, приоритет, срок, чек-лист. Не все фильтры, уведомления и массовые операции | 1 |
| Места, идеи и ссылки | EntryEditor | Ссылки, категории, адреса, стоимость идеи, статусы и планирование | 2 |
| Заметки | EntryEditor | Тема, текст, закрепление, поиск и порядок | 2 |
| Цели и привычки | Entries | Этапы, прогресс, расписание и отметки. Не все истории, серии и сравнения | 1 |
| Медиа и старые категории | Entries | Статус и оценка, старые карточки. Нет полной аналитики оценок и всех полей ранних типов | 1 |
| Путешествия | Trips, TripDetail | Даты, города, маршрут, бронь, списки, архив, альбом, расходы. Нет всех связей с ранее созданными задачами и сводок | 1 |
| Документы бронирования | BookingFiles, FilePreview | Загрузка, чтение PDF и снимков, системный экспорт и удаление | 2 |
| Расходы, бюджеты и расчёты | Finance | Периоды, суммы и доли, бюджеты и баланс. Неполные отчёты, в ответе расчёта отсутствует id | 1 |
| Профили | People | Доступные имена и аватары обоих участников, город, пол, день рождения и видимость своей даты | 2 |
| Ответы и желания | Preferences, Wishes | Создание и видимость, изображения, статусы, личный сюрприз. Нет полной подборки вопросов и фильтров | 1 |
| Семейные даты | Milestones | Памятные события и дети, правка и удаление, видимость и чувствительность | 2 |
| Уведомления внутри TWO | Inbox | Чтение, отметки, категории и тихие часы. Не все варианты маршрутов и длинная история | 1 |
| Доставка на устройство | PushDelegate | Переходы по разрешённому пути. Регистрация и доставка APNs заблокированы | 0 |
| Навигация и возврат | SpaceTabs, Navigator | Пять независимых стеков и восстановление. Ограниченный разбор ссылок и переходов | 1 |

**39 из 56 баллов, или 69,6% по оценке исходников.** Двенадцать групп получили по два балла, пятнадцать по одному, одна ноль. Это приблизительная мера объёма переноса, чувствительная к выбранной группировке. На устройстве не подтверждена ни одна группа. Для подтверждённого паритета нужны сборка в Xcode, сравнение сценариев на двух платформах и тесты с изолированной парой на разрешённом стенде.

Дополнительные нативные сценарии представлены Keychain с биометрией, закрытым кешем, EventKit, MapKit, экспортом документов и тремя виджетами. По ним до запуска на iPhone сохраняется статус «подготовлено». В Mock симулируется тестовый сервер, часть сложных действий недоступна, состояние живёт до завершения процесса. Данные и права определяются настоящим backend только в рабочих схемах.
