'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { getDb } from '@/config/supabase';
import { AccessError, requireRole } from '@/lib/auth/currentEmployee';

import { retireTripCards } from '@/modules/notifications/retire';
import { issueTooSoon, issueTooSoonReason } from '@/modules/trips/bookingConflicts';
import { acceptKeys, submitReturn } from '@/modules/trips/returnService';
import { tripLabelFrom } from '@/modules/trips/tripLabel';

import { notifyKeysIssued } from './notify';
import { listReceptionDay } from './queries';
import { undoClose, undoIssue } from './undo';

import type { ActionResult } from '@/lib/types';
import type { ReturnInput } from '@/modules/trips/returnService';
import type { ReceptionDay } from './queries';

/**
 * Выдача и приём ключей (Э4). Работает рецепция, видит и АХО.
 */

const tripIdSchema = z.number().int().positive('Непонятный номер заявки');

/** День, который рецепция открыла: «2026-11-24». Не задан — сегодня. */
const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Непонятная дата')
  .optional();

function failure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof AccessError) {
    return { success: false, error: error.message };
  }
  console.error(fallback, error);
  return { success: false, error: fallback };
}

export async function loadReceptionDay(
  token: string,
  day?: string,
): Promise<ActionResult<ReceptionDay>> {
  try {
    await requireRole(token, 'reception', 'aho');

    const parsed = daySchema.safeParse(day);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    return { success: true, data: await listReceptionDay(parsed.data) };
  } catch (error) {
    return failure(error, 'Не удалось загрузить экран рецепции.');
  }
}

interface TripForIssue {
  id: number;
  status: string;
  car_id: string | null;
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
  docs_revision: number;
  needs_documents: boolean;
  keys_issued_at: string | null;
}

/**
 * Выдать ключи.
 *
 * Здесь закрепляется начальное показание одометра: берётся текущее значение
 * машины и сохраняется снимком в поездке. Дальше машина может быть исправлена
 * кем угодно — пробег этой поездки считается от снимка, а не от живого
 * значения.
 */
export async function issueKeys(
  token: string,
  tripId: number,
): Promise<ActionResult<ReceptionDay>> {
  try {
    const employee = await requireRole(token, 'reception', 'aho');

    const parsed = tripIdSchema.safeParse(tripId);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const db = getDb();

    const { data: trip, error } = await db
      .from('trips')
      .select('id, status, car_id, docs_ready_at, docs_recheck_required, docs_revision, needs_documents, keys_issued_at')
      .eq('id', parsed.data)
      .maybeSingle<TripForIssue>();

    if (error || !trip) {
      return { success: false, error: 'Заявка не найдена.' };
    }
    if (trip.keys_issued_at !== null) {
      return { success: false, error: 'Ключи по этой заявке уже выданы.' };
    }
    if (!['booked', 'docs_ready'].includes(trip.status)) {
      return { success: false, error: 'Заявка отменена или уже закрыта.' };
    }
    if (trip.needs_documents && (trip.docs_ready_at === null || trip.docs_recheck_required)) {
      // Рецепция выдаёт документы вместе с ключами: без готовых документов
      // выдавать нечего. Если ехать нужно срочно, отметить готовность может АХО.
      // Поездке по Минску документы не нужны, ключи выдаются сразу.
      return {
        success: false,
        error: 'Документы не готовы. Ключи выдаются вместе с документами.',
      };
    }
    if (!trip.car_id) {
      return { success: false, error: 'В заявке не выбрана машина.' };
    }

    // Инвариант требований: следующую выдачу машины нельзя оформить, пока не
    // закрыта предыдущая поездка.
    const { data: busy, error: busyError } = await db
      .from('trips')
      .select('id, route, starts_at, ends_at')
      .eq('car_id', trip.car_id)
      .eq('status', 'in_trip')
      .returns<{ id: number; route: string; starts_at: string; ends_at: string }[]>();

    if (busyError) {
      return { success: false, error: 'Не удалось проверить машину. Попробуйте ещё раз.' };
    }
    const inTrip = (busy ?? [])[0];

    if (inTrip) {
      const label = tripLabelFrom(inTrip.id, inTrip.starts_at, inTrip.ends_at);

      return {
        success: false,
        error: `Машина ещё в поездке ${label}. Сначала примите её.`,
      };
    }

    // Требование: следующая бронь — не раньше чем через 10 минут после
    // фактического возврата. Проверяется здесь, а не ограничением базы:
    // закрытая поездка время больше не занимает (миграция 0004), иначе
    // просроченный возврат вообще нельзя принять.
    const tooSoon = await issueTooSoon(trip.car_id, new Date());

    if (tooSoon) {
      return { success: false, error: issueTooSoonReason(tooSoon) };
    }

    const { data: car, error: carError } = await db
      .from('cars')
      .select('odometer_km')
      .eq('id', trip.car_id)
      .maybeSingle<{ odometer_km: number | null }>();

    if (carError || !car || car.odometer_km === null) {
      return { success: false, error: 'Не удалось прочитать одометр машины.' };
    }

    const now = new Date().toISOString();

    let issue = db
      .from('trips')
      .update({
        status: 'in_trip',
        keys_issued_at: now,
        keys_issued_by: employee.id,
        // Снимок начального показания: значение при прошлом возврате.
        odometer_start_km: car.odometer_km,
        updated_at: now,
      })
      .eq('id', parsed.data)
      .eq('status', trip.status)
      .eq('car_id', trip.car_id)
      // Любая правка заявки, и смена «Минск / область» тоже, увеличивает
      // docs_revision: выдаём ровно ту версию, которую рецепция видела.
      .eq('docs_revision', trip.docs_revision)
      .eq('needs_documents', trip.needs_documents)
      .is('keys_issued_at', null);

    if (trip.needs_documents) {
      issue = issue.eq('docs_ready_at', trip.docs_ready_at).eq('docs_recheck_required', false);
    }

    const { data: updated, error: updateError } = await issue
      .select('id')
      .returns<{ id: number }[]>();

    if (updateError) {
      console.error(`Поездка #${parsed.data}: не удалось выдать ключи`, updateError);
      return { success: false, error: 'Не получилось сохранить. Попробуйте ещё раз.' };
    }

    if ((updated ?? []).length === 0) {
      return { success: false, error: 'Заявка изменилась. Обновите экран и проверьте её перед выдачей.' };
    }

    const { error: eventError } = await db.from('trip_events').insert({
      trip_id: parsed.data,
      kind: 'keys_issued',
      payload: { odometer_start_km: car.odometer_km },
      actor_employee: employee.id,
    });

    if (eventError) {
      console.error(`Поездка #${parsed.data}: событие о выдаче не записано`, eventError);
    }

    await notifyKeysIssued(parsed.data);

    // Менять заявку поздно: машина уехала. Карточки, которые это предлагали,
    // заменяем итогом, чтобы кнопки в чатах не остались живыми.
    await retireTripCards(parsed.data, ['K1', 'K3', 'K13', 'K14', 'K16'], {
      title: 'Ключи выданы',
      note: 'Поездка началась: переносить, отменять и менять состав уже нельзя.',
    });

    revalidatePath('/reception');
    revalidatePath('/');

    return { success: true, data: await listReceptionDay() };
  } catch (error) {
    return failure(error, 'Не удалось выдать ключи.');
  }
}

/**
 * «Принять» у поездки с водителем: рецепция вносит данные возврата и сразу
 * принимает ключи (решение 10.12 — водители Telegram не используют).
 *
 * Данные вносит один человек: `submitReturn` пишет их, только если одометр
 * ещё пуст. Если ключи после этого не приняты (например, остаток брони уже
 * заняли), данные остаются, и «Принять» можно нажать ещё раз — уже без формы.
 */
export async function acceptTripWithReturn(
  token: string,
  tripId: number,
  input: ReturnInput,
): Promise<ActionResult<ReceptionDay>> {
  try {
    const employee = await requireRole(token, 'reception', 'aho');

    const parsed = tripIdSchema.safeParse(tripId);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const entered = await submitReturn(
      parsed.data,
      {
        employeeId: employee.id,
        isAho: employee.roles.includes('aho'),
        isReception: employee.roles.includes('reception'),
      },
      input,
    );

    if (!entered.ok) {
      return { success: false, error: entered.reason };
    }

    const accepted = await acceptKeys(parsed.data, employee.id);

    revalidatePath('/reception');
    revalidatePath('/');

    if (!accepted.ok) {
      return {
        success: false,
        error: `Данные возврата сохранены, но ключи не приняты: ${accepted.reason}`,
      };
    }

    return { success: true, data: await listReceptionDay() };
  } catch (error) {
    return failure(error, 'Не удалось принять ключи.');
  }
}

/** «Отменить выдачу»: ключи выдали не по той заявке или раньше времени. */
export async function undoKeyIssue(
  token: string,
  tripId: number,
): Promise<ActionResult<ReceptionDay>> {
  try {
    const employee = await requireRole(token, 'reception', 'aho');

    const parsed = tripIdSchema.safeParse(tripId);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const outcome = await undoIssue(parsed.data, employee.id);
    if (!outcome.ok) {
      return { success: false, error: outcome.reason };
    }

    revalidatePath('/reception');
    revalidatePath('/');
    revalidatePath(`/trips/${parsed.data}`);

    return { success: true, data: await listReceptionDay() };
  } catch (error) {
    return failure(error, 'Не удалось отменить выдачу.');
  }
}

/** «Отменить приём»: ключи приняли не у той поездки или по ошибке. */
export async function undoKeyReturn(
  token: string,
  tripId: number,
): Promise<ActionResult<ReceptionDay>> {
  try {
    const employee = await requireRole(token, 'reception', 'aho');

    const parsed = tripIdSchema.safeParse(tripId);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const outcome = await undoClose(parsed.data, employee.id);
    if (!outcome.ok) {
      return { success: false, error: outcome.reason };
    }

    revalidatePath('/reception');
    revalidatePath('/');
    revalidatePath('/cars');
    revalidatePath(`/trips/${parsed.data}`);

    return { success: true, data: await listReceptionDay() };
  } catch (error) {
    return failure(error, 'Не удалось отменить приём.');
  }
}

/**
 * «Принять» на рецепции: ключи сданы, поездка закрывается.
 *
 * Доступно только после корректного показания одометра — проверку держит
 * `acceptKeys`, а не экран: ту же кнопку увидит и АХО.
 */
export async function acceptTripKeys(
  token: string,
  tripId: number,
): Promise<ActionResult<ReceptionDay>> {
  try {
    const employee = await requireRole(token, 'reception', 'aho');

    const parsed = tripIdSchema.safeParse(tripId);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const outcome = await acceptKeys(parsed.data, employee.id);

    if (!outcome.ok) {
      return { success: false, error: outcome.reason };
    }

    revalidatePath('/reception');
    revalidatePath('/');

    return { success: true, data: await listReceptionDay() };
  } catch (error) {
    return failure(error, 'Не удалось принять ключи.');
  }
}
