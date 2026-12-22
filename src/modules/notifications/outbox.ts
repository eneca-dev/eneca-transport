import 'server-only';

import { DRIVER_TELEGRAM_ENABLED } from '@/config/app';
import { getDb } from '@/config/supabase';
import { RetryableNotificationError } from '@/lib/bots/deliveryError';
import { NotInstalledError, sendCard } from '@/lib/bots/teamsSender';
import { sendTelegramMessage } from '@/lib/bots/telegram';
import { findEmployeeByOid } from '@/modules/employees/queries';

import { retireTripCards } from './retire';

import type { NotificationDelivery } from '@/lib/bots/deliveryError';

/**
 * Журнал исходящих сообщений.
 *
 * Ключ занимается ДО отправки, а не после. Разница существенная: карточку по
 * событию (бронь создана) можно отправить и потом записать — событие одно.
 * Карточку по сроку планировщик встретит в каждом проходе, то есть каждую
 * минуту, и если ключ занять после отправки, автор получит её шестьдесят раз
 * в час. Поэтому порядок один для всех: занять ключ, отправить, отметить.
 *
 * Занятый ключ — это уникальный индекс на `notifications.dedupe_key`. Второй
 * проход получает отказ базы и ничего не отправляет.
 */

export type Channel = 'teams' | 'telegram';

export type Recipient = { employeeId: string } | { driverId: string };

export interface OutboxEntry {
  /** 'K1'…'K16', 'T1'…'T6'. */
  template: string;
  channel: Channel;
  /** `null` — сообщение не про конкретную поездку (например, сводка дня). */
  tripId: number | null;
  recipient: Recipient;
  /** Например «K16:trip:127». Уникален на всю таблицу. */
  dedupeKey: string;
  payload?: Record<string, unknown>;
}

const MAX_ATTEMPTS = 3;
const UNKNOWN_OUTCOME = 'Исход отправки неизвестен. Автоматического повтора нет.';

/**
 * Занять ключ. Возвращает номер записи или `null`, если такое сообщение уже
 * отправляли или отправляют.
 */
export async function claim(entry: OutboxEntry): Promise<number | null> {
  // Водители Telegram не используют (решение 10.12). Закрыто здесь, а не в
  // каждом отправителе: ни одно Т-сообщение не уйдёт, какой бы путь к нему ни
  // вёл. Ключ не занимается, чтобы при включении бота не мешать отправке.
  if (entry.channel === 'telegram' && !DRIVER_TELEGRAM_ENABLED) {
    return null;
  }

  const { data, error } = await getDb()
    .from('notifications')
    .insert({
      template: entry.template,
      channel: entry.channel,
      trip_id: entry.tripId,
      recipient_employee: 'employeeId' in entry.recipient ? entry.recipient.employeeId : null,
      recipient_driver: 'driverId' in entry.recipient ? entry.recipient.driverId : null,
      payload: entry.payload ?? {},
      send_after: new Date().toISOString(),
      dedupe_key: entry.dedupeKey,
    })
    .select('id')
    .returns<{ id: number }[]>();

  if (error) {
    // 23505 — ключ занят. Это и есть защита от повтора, а не сбой.
    if (error.code !== '23505') {
      console.error(`Не удалось занять ключ ${entry.dedupeKey}`, error);
    }
    return null;
  }

  return data?.[0]?.id ?? null;
}

async function markSent(id: number, externalMessageId: string | number, attempts: number): Promise<boolean> {
  const { error } = await getDb()
    .from('notifications')
    .update({
      sent_at: new Date().toISOString(),
      attempts,
      external_message_id: String(externalMessageId),
      failed_at: null,
      last_error: null,
      retry_delivery: null,
    })
    .eq('id', id);

  if (error) {
    console.error(`Не удалось отметить отправку ${id}`, error);
  }
  return !error;
}

async function markFailed(id: number, reason: string, attempts: number): Promise<void> {
  const { error } = await getDb()
    .from('notifications')
    .update({ failed_at: new Date().toISOString(), attempts, last_error: reason, retry_delivery: null })
    .eq('id', id);

  if (error) {
    console.error(`Не удалось отметить отказ ${id}`, error);
  }
}

async function attemptDelivery(
  id: number,
  attempts: number,
  send: () => Promise<string | number>,
): Promise<boolean> {
  try {
    return await markSent(id, await send(), attempts);
  } catch (error) {
    const retryAt = error instanceof RetryableNotificationError
      ? new Date(Date.now() + Math.max(60_000 * attempts, error.retryAfterMs)) : null;
    if (error instanceof RetryableNotificationError && retryAt && Number.isFinite(retryAt.getTime()) && attempts < MAX_ATTEMPTS) {
      const { error: scheduleError } = await getDb().from('notifications').update({
        attempts,
        failed_at: new Date().toISOString(),
        last_error: error.message,
        send_after: retryAt.toISOString(),
        retry_delivery: error.delivery,
      }).eq('id', id);
      if (scheduleError) console.error('Не удалось запланировать повтор', { id, code: scheduleError.code });
      return false;
    }
    const reason = error instanceof RetryableNotificationError ? 'Исчерпан лимит повторов после ответа 429.'
      : error instanceof NotInstalledError ? 'Приложение Teams не установлено у получателя.' : UNKNOWN_OUTCOME;
    console.error('Уведомление не отправлено', { id, reason });
    await markFailed(id, reason, attempts);
    return false;
  }
}

/**
 * Отправить один раз: занять ключ, отправить, отметить.
 *
 * Ошибку отправки не выбрасывает — причина остаётся в `last_error`. Вызывающий
 * код продолжает работу: недоставленное сообщение не повод отменять бронь.
 */
export async function deliverOnce(
  entry: OutboxEntry,
  send: () => Promise<string | number>,
): Promise<void> {
  const id = await claim(entry);

  if (id === null) {
    return;
  }

  await attemptDelivery(id, 1, send);
}

/** Отметить отправку, которая невозможна: получателю некуда писать. */
export async function skipDelivery(entry: OutboxEntry, reason: string): Promise<void> {
  const id = await claim(entry);
  if (id !== null) {
    await markFailed(id, reason, 0);
  }
}

interface PendingNotification {
  id: number;
  trip_id: number | null;
  template: string;
  recipient_employee: string | null;
  recipient_driver: string | null;
  payload: Record<string, unknown>;
  retry_delivery: NotificationDelivery;
  attempts: number;
  send_after: string;
  created_at: string;
}

async function retryStillRelevant(row: PendingNotification): Promise<boolean> {
  if (row.trip_id === null) return true;
  const { data: trip, error } = await getDb().from('trips')
    .select('status, docs_revision, docs_ready_at, docs_recheck_required, needs_documents, updated_at, driver_id, driver_assigned_at, driver_confirmation, odometer_end_km')
    .eq('id', row.trip_id).maybeSingle();
  if (error) throw error;
  if (!trip) return false;
  if (row.template === 'K3') {
    return trip.needs_documents && trip.docs_revision === row.payload.docsRevision && ['booked', 'docs_ready'].includes(trip.status)
      && (trip.docs_ready_at === null || trip.docs_recheck_required);
  }
  if (row.template === 'T1') {
    return trip.driver_id === row.recipient_driver && trip.driver_assigned_at === row.payload.driverAssignedAt
      && ['booked', 'docs_ready'].includes(trip.status) && trip.driver_confirmation === 'pending';
  }
  // К19 не устаревает от закрытия поездки: рецепция закрывает её тем же
  // нажатием. Устаревает, только если показание исправили.
  if (row.template === 'K19') {
    return trip.odometer_end_km === row.payload.odometerEndKm;
  }
  return Date.parse(trip.updated_at) <= Date.parse(row.created_at);
}

async function retryRecipientIsCurrent(row: PendingNotification): Promise<boolean> {
  const delivery = row.retry_delivery;
  if (delivery.channel === 'telegram' && !DRIVER_TELEGRAM_ENABLED) return false;
  if (delivery.channel === 'teams') {
    const employee = await findEmployeeByOid(delivery.entraOid);
    if (!employee?.isActive || employee.id !== row.recipient_employee) return false;
    if (row.template === 'K3') return employee.roles.includes('finance');
    if (['K10', 'K11', 'K14', 'K14_LATE', 'AHO_UNDELIVERED'].includes(row.template) ||
        (row.template === 'K13' && row.payload.forAho === true)) {
      return employee.roles.includes('aho');
    }
    if (row.template === 'K15' && employee.roles.includes('aho')) return true;
    if (row.template === 'K18') return employee.roles.includes('reception');
    if (row.template === 'K19') return employee.roles.includes('aho') || employee.roles.includes('reception');
    if (row.template === 'K12' && (employee.roles.includes('finance') || employee.roles.includes('reception'))) return true;
    if (row.trip_id === null) return true;

    const db = getDb();
    if (row.template !== 'K2') {
      const { data: authored, error } = await db.from('trips').select('id')
        .eq('id', row.trip_id).eq('author_id', employee.id).maybeSingle();
      if (error) throw error;
      if (authored) return true;
    }
    // К4, К5 и К7 уходят едущим: участникам тоже (решение 10.12).
    if (!['K2', 'K4', 'K5', 'K7', 'K12'].includes(row.template)) return false;
    const { data: member, error } = await db.from('trip_participants').select('employee_id')
      .eq('trip_id', row.trip_id).eq('employee_id', employee.id).maybeSingle();
    if (error) throw error;
    return member !== null;
  }
  const { data: driver, error } = await getDb().from('drivers').select('telegram_chat_id')
    .eq('id', row.recipient_driver).eq('is_active', true).maybeSingle();
  if (error) throw error;
  if (driver?.telegram_chat_id !== delivery.chatId) return false;
  if (row.trip_id === null || row.template === 'T4') return true;
  const { data: assigned, error: tripError } = await getDb().from('trips').select('id')
    .eq('id', row.trip_id).eq('driver_id', row.recipient_driver).maybeSingle();
  if (tripError) throw tripError;
  return assigned !== null;
}

async function retryOne(db: ReturnType<typeof getDb>, row: PendingNotification): Promise<boolean> {
  const relevant = await retryStillRelevant(row) && await retryRecipientIsCurrent(row);
  const attempts = row.attempts + 1;
  // Снимаем повтор до вызова провайдера. Если процесс оборвётся после отправки,
  // второй обработчик не выдаст ещё одно сообщение с неизвестным исходом.
  const { data: claimed, error } = await db.from('notifications').update({
    retry_delivery: null,
    attempts: relevant ? attempts : row.attempts,
    failed_at: new Date().toISOString(),
    last_error: relevant ? UNKNOWN_OUTCOME : 'Уведомление утратило актуальность.',
  }).eq('id', row.id).eq('attempts', row.attempts).eq('send_after', row.send_after)
    .not('retry_delivery', 'is', null).is('sent_at', null).select('id').maybeSingle();
  if (error) throw error;
  if (!claimed || !relevant) return false;

  const delivery = row.retry_delivery;
  const sent = await attemptDelivery(row.id, attempts, () => delivery.channel === 'teams'
    ? sendCard(delivery.employeeId, delivery.entraOid, delivery.card)
    : sendTelegramMessage(delivery.chatId, delivery.text, delivery.options));
  if (sent && row.template === 'K3' && row.trip_id !== null && !(await retryStillRelevant(row))) {
    await retireTripCards(row.trip_id, ['K3'], {
      title: 'Заявка изменилась',
      note: 'Откройте актуальную заявку, чтобы проверить документы.',
      outdatedDocs: true,
      throughDocsRevision: Number(row.payload.docsRevision),
    });
  }
  return sent;
}

export async function runNotificationRetries(): Promise<number> {
  const db = getDb();
  const { data, error } = await db.from('notifications')
    .select('id, trip_id, template, recipient_employee, recipient_driver, payload, retry_delivery, attempts, send_after, created_at')
    .not('retry_delivery', 'is', null).is('sent_at', null)
    .lte('send_after', new Date().toISOString()).order('send_after').order('id')
    .limit(10).returns<PendingNotification[]>();
  if (error) {
    console.error('Не удалось прочитать повторы уведомлений', { code: error.code });
    return 0;
  }

  const results = await Promise.allSettled((data ?? []).map((row) => retryOne(db, row)));
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') console.error('Не удалось обработать повтор', { id: data?.[index].id });
  }
  return results.filter((result) => result.status === 'fulfilled' && result.value).length;
}
