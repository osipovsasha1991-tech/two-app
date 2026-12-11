declare module "web-push" {
  export interface PushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }
  export interface VapidDetails {
    subject: string;
    publicKey: string;
    privateKey: string;
  }
  export function setVapidDetails(subject: string, publicKey: string, privateKey: string): void;
  export function sendNotification(
    subscription: PushSubscription,
    payload?: string | Buffer,
    options?: { vapidDetails?: VapidDetails; TTL?: number; urgency?: "very-low" | "low" | "normal" | "high"; topic?: string; timeout?: number }
  ): Promise<{ statusCode: number }>;
}
