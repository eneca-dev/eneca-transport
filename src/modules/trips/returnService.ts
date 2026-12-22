import 'server-only';

import { z } from 'zod';

import { DRIVER_TELEGRAM_ENABLED } from '@/config/app';
import { getDb } from '@/config/supabase';
import { formatMoment } from '@/lib/datetime';
import { retireTripCards } from '@/modules/notifications/retire';

import { lateReturnConflicts, lateReturnReason } from './bookingConflicts';
import { alreadyEnteredReason, loadReturnAuthors } from './returnAuthor';
import { notifyDriverTripClosed } from './notifyDriverReturn';
import { mileageWarning } from './mileageCheck';
import {
  notifyAhoOdometerTooLow,
  notifyAhoRemark,
  notifyMileageTooHigh,
  notifyTripClosed,
} from './notifyReturn';

/**
 * Возврат поездки: показание одометра, состояние, примечание, приём ключей.
 *
 * Отдельно от Server Action, потому что тот же возврат оформляет водитель в
 * Telegram, где токена вкладки нет. Условия должны быть одни: разойдутся — и
 * пробег посчитается по-разному в зависимости от того, кто сдавал машину.
 */

const returnSchema = z.object({
  odometerKm: z.number({ error: 'Укажите показание одометра' }).int('Только целое число')
    .min(0, 'Не может быть отрицательным').max(10_000_000, 'Слишком большое значение'),
  conditionOk: z.boolean(),
  note: z.string().trim().max(500, 'Слишком длинное примечание'),
  // Заправка во время поездки — как в бумажном журнале выездов. Необязательно.
  // Ноль не принимается: «не заправлялись» — это пустое поле, иначе в журнале
  // появилась бы заправка на 0 л с местом. Хранится с точностью до 0,1 л.
  fuelLiters: z.number({ error: 'Литры укажите числом, например 35,5' })
    .positive('Если не заправлялись, оставьте поле «Заправка» пустым')
    .max(2000, 'Слишком большое значение заправки')
    .transform((liters) => Math.round(liters * 10) / 10)
    .nullable(),
  fuelPlace: z.string().trim().max(200, 'Слишком длинное значение'),
}).refine((value) => value.fuelLiters !== null || value.fuelPlace === '', {
  message: 'Указано место заправки, но не указаны литры',
  path: ['fuelLiters'],
});

export type ReturnInput = z.infer<typeof returnSchema>;

export type ReturnOutcome =
  | { ok: true; warning?: string }
  | { ok: false; reason: string };

interface TripRow {
  id: number;
  status: string;
  car_id: string | null;
  author_id: string;
  driver_id: string | null;
  needs_driver: boolean;
  starts_at: string;
  ends_at: string;
  odometer_start_km: number | null;
  odometer_end_km: number | null;
  needs_documents: boolean;
  keys_issued_at: string | null;
}

const TRIP_SELECT =
  'id, status, car_id, author_id, driver_id, needs_driver, starts_at, ends_at, ' +
  'odometer_start_km, odometer_end_km, needs_documents, keys_issued_at';

/** Кто оформляет возврат: сотрудник во вкладке или водитель в Telegram. */
export type ReturnActor = { employeeId: string } | { driverId: string };

/**
 * Принять показание одометра и состояние машины.
 *
 * Поездка при этом не закрывается: по требованиям закрывает её рецепция, когда
 * принимает ключи. Возврат лишь появляется на её экране, и ждать планового
 * времени для этого не нужно — досрочный возврат оформляется так же.
 */
export async function submitReturn(
  tripId: number,
  actor: { employeeId: string; isAho: boolean; isReception: boolean },
  input: ReturnInput,
): Promise<ReturnOutcome> {
  const db = getDb();

  const { data: trip, error } = await db
    .from('trips')
    .select(TRIP_SELECT)
    .eq('id', tripId)
    .maybeSingle<TripRow>();

  if (error || !trip) {
    return { ok: false, reason: 'Поездка не найдена или недоступна.' };
  }

  /**
   * Кто вносит данные (решение 10.12): по поездке без водителя — автор, по
   * поездке с водителем — рецепция, пока водители не в Telegram. АХО может
   * внести за отсутствующего. Но исправить уже внесённое до приёма может
   * только тот, кто вносил, — и АХО тоже: обе сотрудницы рецепции состоят
   * в АХО, и исключение для неё отменило бы правило «вносит один». После
   * приёма АХО исправляет через «Исправить показание» с причиной.
   */
  const byReception = actor.isReception && trip.needs_driver && !DRIVER_TELEGRAM_ENABLED;
  const byAuthor = trip.author_id === actor.employeeId && !trip.needs_driver;

  if (!actor.isAho && !byReception && !byAuthor) {
    if (trip.author_id !== actor.employeeId) {
      return { ok: false, reason: 'Поездка не найдена или недоступна.' };
    }
    return {
      ok: false,
      reason: DRIVER_TELEGRAM_ENABLED
        ? 'Поездку с водителем возвращает водитель через Telegram.'
        : 'Данные возврата поездки с водителем вносит рецепция.',
    };
  }
  const parsed = returnSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: parsed.error.issues[0].message };
  if (trip.status !== 'in_trip') {
    return {
      ok: false,
      reason:
        trip.status === 'closed'
          ? 'Поездка уже закрыта.'
          : 'Ключи ещё не выданы — возвращать нечего.',
    };
  }
  if (trip.odometer_start_km === null) {
    // Такого быть не должно: снимок ставится при выдаче ключей. Но если его
    // нет, считать пробег не от чего, и молча писать значение нельзя.
    return { ok: false, reason: 'У поездки нет начального показания. Обратитесь в АХО.' };
  }

  // Данные вносит один человек (решение 10.12). Исправить их до приёма ключей
  // может только он: иначе двое из рецепции перезаписывали бы друг друга.
  if (trip.odometer_end_km !== null) {
    const entered = (await loadReturnAuthors([tripId])).get(tripId) ?? null;

    if (!entered || entered.employeeId !== actor.employeeId) {
      return { ok: false, reason: alreadyEnteredReason(entered) };
    }
  }

  // Требование: значение меньше начального не сохраняется, человек вводит
  // заново, а АХО получает К11. Пробег не может быть отрицательным.
  if (input.odometerKm < trip.odometer_start_km) {
    await notifyAhoOdometerTooLow(tripId, input.odometerKm, actor);
    return {
      ok: false,
      reason:
        `Показание меньше начального (${trip.odometer_start_km.toLocaleString('ru-RU')} км). ` +
        'Проверьте цифры на приборной панели и введите снова.',
    };
  }

  const now = new Date().toISOString();

  const update = db
    .from('trips')
    .update({
      odometer_end_km: input.odometerKm,
      condition_ok: input.conditionOk,
      return_note: parsed.data.note || null,
      fuel_liters: parsed.data.fuelLiters,
      fuel_place: parsed.data.fuelPlace || null,
      updated_at: now,
    })
    .eq('id', tripId)
    .eq('status', 'in_trip');

  // Условие на прежнее значение — в самой записи: двое, нажавшие одновременно,
  // прочитали пустой одометр оба, а запишет только первый.
  if (trip.odometer_end_km === null) update.is('odometer_end_km', null);
  else update.eq('odometer_end_km', trip.odometer_end_km);

  if (!actor.isAho) {
    if (byReception) update.eq('needs_driver', true);
    else update.eq('author_id', actor.employeeId).eq('needs_driver', false);
  }
  const { data: updated, error: updateError } = await update.select('id').maybeSingle<{ id: number }>();

  if (updateError) {
    console.error(`Поездка #${tripId}: не удалось записать возврат`, updateError);
    return { ok: false, reason: 'Не получилось сохранить. Попробуйте ещё раз.' };
  }
  if (!updated) {
    const entered = (await loadReturnAuthors([tripId])).get(tripId) ?? null;
    return {
      ok: false,
      reason: entered && entered.employeeId !== actor.employeeId
        ? alreadyEnteredReason(entered)
        : 'Поездка изменилась. Обновите экран.',
    };
  }

  // История показаний: сюда же потом лягут исправления после закрытия.
  const { error: readingError } = await db.from('odometer_readings').insert({
    trip_id: tripId,
    car_id: trip.car_id,
    kind: 'return',
    value_km: input.odometerKm,
    entered_by_employee: actor.employeeId,
  });

  if (readingError) {
    console.error(`Поездка #${tripId}: показание не попало в историю`, readingError);
  }

  const { error: eventError } = await db.from('trip_events').insert({
    trip_id: tripId,
    kind: 'return_submitted',
    payload: {
      odometer_end_km: input.odometerKm,
      condition_ok: input.conditionOk,
    },
    actor_employee: actor.employeeId,
  });

  if (eventError) {
    console.error(`Поездка #${tripId}: событие о возврате не записано`, eventError);
  }

  // К10 уходит и на замечание, и на примечание: АХО решает, что с этим делать.
  if (!input.conditionOk || input.note.trim()) {
    await notifyAhoRemark(tripId, { employeeId: actor.employeeId });
  }

  // Большой пробег сохраняется, но АХО и рецепция узнают о нём сразу (К19):
  // сверить с одометром проще, пока машина стоит у офиса.
  const warning = mileageWarning(
    {
      odometerStartKm: trip.odometer_start_km,
      odometerEndKm: input.odometerKm,
      keysIssuedAt: trip.keys_issued_at,
      needsDocuments: trip.needs_documents,
    },
    new Date(),
  );
  if (warning) {
    // Показание уже записано: сбой рассылки не должен выглядеть как отказ.
    try {
      await notifyMileageTooHigh(tripId, { employeeId: actor.employeeId });
    } catch (notifyError) {
      console.error(`Поездка #${tripId}: К19 о большом пробеге не отправлена`, notifyError);
    }
  }

  // Показание передано — запрашивать его второй раз карточке К8 незачем.
  await retireTripCards(tripId, ['K8'], {
    title: 'Показание одометра принято',
    note: `Записано ${input.odometerKm.toLocaleString('ru-RU')} км. Осталось сдать ключи на рецепции.`,
  });

  // К18 лежит у всей рецепции. Данные внёс один — у остальных карточку
  // заменяет итог с его именем, чтобы никто не начал вносить второй раз.
  if (trip.needs_driver) {
    const entered = (await loadReturnAuthors([tripId])).get(tripId);
    await retireTripCards(tripId, ['K18'], {
      title: 'Данные возврата внесены',
      note: entered
        ? `${entered.name}, ${formatMoment(new Date(entered.at))}: ${input.odometerKm.toLocaleString('ru-RU')} км.`
        : `Записано ${input.odometerKm.toLocaleString('ru-RU')} км.`,
    });
  }

  return warning ? { ok: true, warning } : { ok: true };
}

/**
 * Приём ключей на рецепции: поездка закрывается.
 *
 * Здесь же текущее показание машины становится равным сданному: оно станет
 * начальным для следующей поездки. Остаток брони освобождается триггером базы,
 * который пересчитывает занятый интервал от фактического возврата.
 */
export async function acceptKeys(tripId: number, employeeId: string): Promise<ReturnOutcome> {
  const db = getDb();

  const { data: trip, error } = await db
    .from('trips')
    .select(TRIP_SELECT)
    .eq('id', tripId)
    .maybeSingle<TripRow>();

  if (error || !trip) {
    return { ok: false, reason: 'Поездка не найдена.' };
  }
  if (trip.status === 'closed') {
    return { ok: false, reason: 'Поездка уже закрыта.' };
  }
  if (trip.status !== 'in_trip') {
    return { ok: false, reason: 'Ключи по этой поездке не выдавались.' };
  }
  // Инвариант требований: поездку нельзя закрыть без показания одометра.
  if (trip.odometer_end_km === null) {
    return {
      ok: false,
      reason: DRIVER_TELEGRAM_ENABLED || !trip.needs_driver
        ? 'Нет показания одометра. Дождитесь, пока его передаст автор или водитель.'
        : 'Нет показания одометра. Внесите данные возврата в форме «Принять».',
    };
  }

  const now = new Date().toISOString();

  const { data: closed, error: closeError } = await db.rpc('close_trip_with_odometer', {
    p_trip_id: tripId,
    p_actor: employeeId,
    p_now: now,
  });

  if (closeError) {
    // 23P01 — занятый интервал машины или водителя наложился на другую бронь.
    if (closeError.code === '23P01') {
      const conflicts = await lateReturnConflicts(
        { id: trip.id, carId: trip.car_id, driverId: trip.driver_id, startsAt: trip.starts_at },
        new Date(now),
      );

      return { ok: false, reason: lateReturnReason(conflicts) };
    }
    console.error(`Поездка #${tripId}: не удалось закрыть`, closeError);
    return { ok: false, reason: 'Не получилось сохранить. Попробуйте ещё раз.' };
  }

  if (closed !== true) {
    return { ok: false, reason: 'Поездка изменилась. Обновите экран.' };
  }

  await notifyTripClosed(tripId);
  // Водителю — Т6, если поездка была с водителем.
  await notifyDriverTripClosed(tripId);

  return { ok: true };
}
