export function matchingVapidKeys(env: NodeJS.ProcessEnv): boolean;
export function providerAuth(endpoint:string,details:import("web-push").VapidDetails): {headers:Record<string,string>}|{vapidDetails:import("web-push").VapidDetails};
export function pushFailure(error:unknown):string;
export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}
export interface NotificationSettingsForPush {
  eventsEnabled?: boolean;
  birthdaysEnabled?: boolean;
  anniversariesEnabled?: boolean;
  travelEnabled?: boolean;
  tasksEnabled?: boolean;
  timeZone: string;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
}
export interface NotificationDeliveryCandidate {
  deliveryKey: string;
  kind: string;
  scheduledAt: string;
}
export interface PushEndpointOptions {
  allowLocalTestTransport?: boolean;
}
export function parseNotificationSubscriptionSecret(value: unknown): Buffer | null;
export function isAllowedPushEndpoint(value: unknown, options?: PushEndpointOptions): boolean;
export function normalizePushSubscription(input: unknown, options?: PushEndpointOptions): PushSubscriptionRecord | null;
export function hashPushEndpoint(endpoint: string, secretValue: string, options?: PushEndpointOptions): Buffer;
export function encryptPushSubscription(subscription: unknown, secretValue: string, iv?: Buffer, options?: PushEndpointOptions): { ciphertext: Buffer; iv: Buffer; tag: Buffer; endpointHash: Buffer };
export function decryptPushSubscription(value: { ciphertext: Buffer; iv: Buffer; tag: Buffer }, secretValue: string, options?: PushEndpointOptions): PushSubscriptionRecord;
export function isValidVapidConfig(env: Record<string, unknown> | NodeJS.ProcessEnv): boolean;
export function buildNotificationDeliveryCandidates(input: { events?: Array<Record<string, unknown>>; automaticEvents?: Array<Record<string, unknown>>; entries?: Array<Record<string, unknown>>; settings?: NotificationSettingsForPush; now?: Date }): NotificationDeliveryCandidate[];
export function notificationDeliveryTag(deliveryKey: string): string;
export function resolveReminderTag(tag: string, sources: { events: unknown[]; automaticEvents: unknown[]; entries: unknown[] }): { tab: "calendar"; event: string; eventDate: string } | {tab: "collection"; entry: string} | null;
export function buildNeutralPushPayload(deliveryKey: string): string;
export function buildMessagePushPayload(key:string,hint:string|null):string;
export function retryPlan(statusCode: number | null, attempts: number, now?: Date): { action: "retry" | "remove-subscription" | "dead-letter"; statusCode: number | null; nextAttemptAt: string | null };
export function processNotificationDeliveries(input: { claim: (limit: number) => Promise<Array<{ id: string; attempts: number; subscription: PushSubscriptionRecord | null; deliveryKey: string; [key: string]: unknown }>>; send: (subscription: PushSubscriptionRecord | null, payload: string, deliveryKey: string, job: { id: string; attempts: number; subscription: PushSubscriptionRecord | null; deliveryKey: string; [key: string]: unknown }) => Promise<{ statusCode?: number; deferUntil?: string; cancel?: boolean } | void>; settle: (id: string, plan: { action: string; statusCode?: number | null; nextAttemptAt?: string | null }) => Promise<void>; limit?: number; now?: Date }): Promise<{ claimed: number; sent: number; retried: number; removed: number; deadLettered: number; deferred: number; cancelled: number }>;
