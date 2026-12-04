import 'server-only';

import type { InlineButton, SendOptions } from './telegram';

export type NotificationDelivery =
  | { channel: 'teams'; employeeId: string; entraOid: string; card: unknown }
  | { channel: 'telegram'; chatId: number; text: string; options: SendOptions | InlineButton[] };

export class RateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super('Сервис доставки ограничил частоту запросов (429)');
  }
}

export class RetryableNotificationError extends RateLimitError {
  readonly #delivery: NotificationDelivery;

  constructor(delivery: NotificationDelivery, retryAfterMs: number) {
    super(retryAfterMs);
    this.#delivery = delivery;
  }

  get delivery(): NotificationDelivery {
    return this.#delivery;
  }
}

export function retryAfterMs(response: Response): number {
  const value = response.headers.get('retry-after');
  if (!value) return 0;
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isSafeInteger(delay) && delay > 0 ? delay : 0;
}
