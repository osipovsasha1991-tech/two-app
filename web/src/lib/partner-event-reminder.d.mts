/** Непрозрачные ID. Допустимы 1–160 символов латиницы, цифр, :_.@+-.
 * Первый символ — буква или цифра. Для разового события используйте
 * стабильный ключ экземпляра, например 'once'. */
export type ReminderReference = Readonly<{ eventId: string; occurrenceId: string }>;
export type ReminderRequest = ReminderReference & Readonly<{
  /** Только из проверенной сессии, не из тела запроса. */
  senderId: string;
  /** Случайный UUID на одно действие, при повторе запроса ключ тот же. */
  requestId: string;
}>;
export type ReminderJob = ReminderReference & Readonly<{
  coupleId: string;
  senderId: string;
  senderMembershipId: string;
  recipientId: string;
  recipientMembershipId: string;
}>;
export type ReminderMember = Readonly<{
  userId: string;
  /** ID текущего периода участия. После выхода и повторного входа меняется. */
  membershipId: string;
  /** Разрешены пользовательские напоминания с учётом настроек получателя. */
  pushEnabled: boolean;
  /** true только если разрешён полный текст на всех выбранных устройствах. */
  showDetails?: boolean;
  /** Только активные подтверждённые привязки к пользователю и текущей сессии.
   * Отозванные, чужие и отключённые устройства исключаются при выборке. */
  deviceIds: readonly string[];
}>;
/** Один подтверждённый экземпляр и действующие члены пары.
 * null, если запись удалена, экземпляр отменён или нет доступа.
 * ID записи должен быть уникален для всех поддерживаемых видов событий. */
export type ReminderSnapshot = Readonly<{
  coupleId: string;
  members: readonly ReminderMember[];
  event: Readonly<{
    id: string;
    coupleId: string;
    occurrenceId: string;
    /** Явный список разрешённых типов. Системные праздники исключены. */
    kind: string;
    visibility: string;
    saved: boolean;
    /** Сервер проверил доступ обоих участников с учётом всех исключений. */
    visibleToBoth: boolean;
    surprise: boolean;
    title?: string;
    /** YYYY-MM-DD, дата конкретного экземпляра в зоне получателя.
     * Для полнодневных событий и дней рождения календарная дата без сдвига. */
    date?: string;
    /** HH:mm в зоне получателя, null для полнодневного события. */
    time?: string | null;
  }>;
}>;

export type ReminderResult =
  | { status: "queued" | "duplicate" | "conflict" | "invalid" | "unavailable" }
  | { status: "cooldown"; retryAfterMs: number };

export interface ReminderTransaction {
  snapshot: ReminderSnapshot | null;
  nowMs: number;
  /** false — новый ключ, true — те же адресат и экземпляр события.
   * При совпадении ключа с другой парой, эпохой членства, событием или
   * экземпляром вернуть conflict. Сравнить с сохранённой записью из БД. */
  requestSeen: boolean | "conflict";
  lastQueuedMs: number | null;
  enqueue(job: ReminderJob): Promise<void>;
}

/**
 * В одной транзакции БД сериализовать запросы по (senderId, requestId)
 * и (coupleId, eventId, occurrenceId, senderId, recipientId), включая
 * первую вставку. Заблокировать необходимые строки или применить эквивалент
 * с повтором при конфликте. После захвата блокировок прочитать свежие
 * snapshot, requestSeen, lastQueuedMs и время сервера в миллисекундах.
 * enqueue атомарно фиксирует оба ключа, момент постановки и одну задачу
 * в outbox под отдельным типом. Дедупликация сохраняется после очистки
 * очереди не меньше срока возможных повторов. Результат вернуть после
 * COMMIT, при ошибке откатить всё. До COMMIT отправка Push исключена.
 */
export type TransactReminder = (
  request: ReminderRequest,
  work: (tx: ReminderTransaction) => Promise<ReminderResult>,
) => Promise<ReminderResult>;

export function queuePartnerReminder(
  request: ReminderRequest,
  transact: TransactReminder,
  cooldownMs?: number,
): Promise<ReminderResult>;

/**
 * Для каждой попытки заново прочитать данные и настройки в БД.
 * null — подавить отправку. Ошибки чтения БД передавать штатной
 * политике повторов. Перед доставкой сверить привязку каждого устройства,
 * пропустить уже обработанные пары (задача, устройство). Поле url —
 * путь для обработчика нажатия, не показывать его в тексте уведомления.
 * linkFor — доверенный генератор прямых путей к событию внутри PWA.
 */
export function preparePartnerPush(
  job: ReminderJob,
  snapshot: ReminderSnapshot | null,
  linkFor: (event: ReminderReference) => string,
): { deviceIds: string[]; payload: { title: string; body: string; url: string } } | null;
