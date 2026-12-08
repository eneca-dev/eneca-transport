import 'server-only';

import { timingSafeEqual } from 'node:crypto';

import { serverEnv } from '@/config/env';

/**
 * Задачи по расписанию вызывает Vercel Cron, а не человек: токена Teams у него
 * нет, поэтому доступ закрыт общим секретом. Vercel сам подставляет его в
 * заголовок `Authorization: Bearer <CRON_SECRET>`, если переменная задана.
 *
 * Адрес задачи публичный, так что без секрета её мог бы запустить кто угодно.
 */
export function isJobRequestAuthorized(request: Request): boolean {
  return secretMatches(request.headers.get('authorization'), `Bearer ${serverEnv.cronSecret}`);
}

/** Сравнение за постоянное время: по скорости отказа секрет не подобрать. */
export function secretMatches(received: string | null, expected: string): boolean {
  if (received === null) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
