'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { getDb } from '@/config/supabase';
import { AccessError, requireRole } from '@/lib/auth/currentEmployee';

import { toMinskDate } from '@/modules/trips/booking';

import { listCars } from './queries';
import { tripsHitByRepair, warnAboutRepair } from '@/modules/trips/affectedBookings';

import { decideRemark } from './remarks';

import type { ActionResult } from '@/lib/types';
import type { AffectedTrip } from '@/modules/trips/affectedBookings';
import type { Car } from './queries';

const remarkSchema = z.object({
  tripId: z.number().int().positive(),
  decision: z.enum(['handled', 'to_repair']),
});
import type { RemarkDecision } from './remarks';

/**
 * Справочник машин (Э8). Ведёт только АХО — так записано в правах участников.
 */

// Номер в свободной форме: белорусские, российские и транзитные номера
// выглядят по-разному, и АХО не должна подбирать формат под проверку.
const recordIdSchema = z.uuid();
const carSchema = z.object({
  plate: z.string().trim().min(3, 'Укажите номер').max(20, 'Слишком длинный номер'),
  model: z.string().trim().min(2, 'Укажите модель').max(60, 'Слишком длинное название'),
  comment: z.string().trim().max(500, 'Комментарий слишком длинный').optional(),
  odometerKm: z
    .number({ error: 'Укажите показание одометра' })
    .int('Только целое число')
    .min(0, 'Не может быть отрицательным')
    .max(10_000_000, 'Слишком большое значение')
    .nullable(),
});

export type CarInput = z.infer<typeof carSchema>;

function failure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof AccessError) {
    return { success: false, error: error.message };
  }
  console.error(fallback, error);
  return { success: false, error: fallback };
}

export async function loadCars(token: string): Promise<ActionResult<Car[]>> {
  try {
    await requireRole(token, 'aho');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось загрузить справочник машин.');
  }
}

export async function createCar(token: string, input: CarInput): Promise<ActionResult<Car[]>> {
  try {
    await requireRole(token, 'aho');

    const parsed = carSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const { error } = await getDb().from('cars').insert({
      plate: parsed.data.plate,
      model: parsed.data.model,
      odometer_km: parsed.data.odometerKm,
      comment: parsed.data.comment || null,
    });

    if (error) {
      // Номер уникален на уровне базы: две записи на одну машину развалили бы
      // историю одометра. Остальные отказы базы пересказывать нельзя: её текст
      // по-английски и про столбцы, а не про машину.
      if (error.code === '23505') {
        return { success: false, error: 'Машина с таким номером уже есть.' };
      }

      console.error('Машина не добавлена', error);
      return { success: false, error: 'Не удалось добавить машину. Попробуйте ещё раз.' };
    }

    revalidatePath('/cars');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось добавить машину.');
  }
}

export async function updateCar(
  token: string,
  carId: string,
  input: CarInput,
): Promise<ActionResult<Car[]>> {
  try {
    await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(carId).success) return { success: false, error: 'Непонятная машина.' };

    const parsed = carSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const { error } = await getDb()
      .from('cars')
      .update({
        plate: parsed.data.plate,
        model: parsed.data.model,
        ...(parsed.data.odometerKm === null ? {} : { odometer_km: parsed.data.odometerKm }),
        comment: parsed.data.comment || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', carId);

    if (error) {
      if (error.code === '23505') {
        return { success: false, error: 'Машина с таким номером уже есть.' };
      }

      console.error('Правка машины не сохранилась', { carId, code: error.code });
      return { success: false, error: 'Не удалось сохранить машину. Попробуйте ещё раз.' };
    }

    revalidatePath('/cars');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось сохранить машину.');
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const repairSchema = z
  .object({
    since: z.string().regex(DATE, 'Укажите, с какого дня машина в ремонте'),
    // Пусто — срок неизвестен: ремонт держится, пока его не снимут вручную.
    until: z.string().regex(DATE, 'Проверьте дату окончания').nullable(),
    note: z.string().trim().max(200, 'Слишком длинная причина').optional(),
  })
  .refine((value) => value.until === null || value.until >= value.since, {
    message: 'Ремонт не может закончиться раньше, чем начался',
    path: ['until'],
  });

export type RepairInput = z.infer<typeof repairSchema>;

/** Поездки, которые заденет ремонт в эти даты, — для формы перед сохранением. */
export async function loadRepairImpact(
  token: string,
  carId: string,
  since: string,
  until: string | null,
): Promise<ActionResult<AffectedTrip[]>> {
  try {
    await requireRole(token, 'aho');

    const parsed = repairSchema.safeParse({ since, until });
    if (!parsed.success) {
      // Пока дата недозаполнена, список просто пуст: это не ошибка ввода.
      return { success: true, data: [] };
    }

    return { success: true, data: await tripsHitByRepair(carId, since, until) };
  } catch (error) {
    return failure(error, 'Не удалось проверить брони на эти даты.');
  }
}

/**
 * Отправить машину в ремонт.
 *
 * Срок бывает известен («до пятницы») и неизвестен («пока не починят»).
 * Неизвестный — это период без даты окончания, и такой на машину может быть
 * только один: его держит частичный уникальный индекс в базе.
 */
export async function startRepair(
  token: string,
  carId: string,
  input: RepairInput,
): Promise<ActionResult<Car[]>> {
  try {
    const employee = await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(carId).success) return { success: false, error: 'Непонятная машина.' };

    const parsed = repairSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const { since, until, note } = parsed.data;
    const db = getDb();

    // Пересечение с уже записанным ремонтом база не проверяет: индекс следит
    // только за открытыми периодами. Два ремонта на одни даты — путаница в
    // календаре, поэтому проверяем здесь.
    const { data: existing, error: existingError } = await db
      .from('car_repairs')
      .select('since, until')
      .eq('car_id', carId)
      .or(`until.is.null,until.gte.${since}`)
      .returns<{ since: string; until: string | null }[]>();

    if (existingError) {
      console.error('Не удалось проверить ремонты', { carId, code: existingError.code });
      return { success: false, error: 'Не удалось проверить ремонты. Попробуйте ещё раз.' };
    }

    const overlap = (existing ?? []).some((row) => until === null || row.since <= until);

    if (overlap) {
      return {
        success: false,
        error: 'На эти даты у машины уже записан ремонт. Снимите прежний или выберите другие даты.',
      };
    }

    const { error } = await db.from('car_repairs').insert({
      car_id: carId,
      since,
      until,
      note: note?.trim() || null,
      created_by: employee.id,
    });

    if (error) {
      // Частичный уникальный индекс не даёт открыть второй ремонт на ту же машину.
      if (error.code === '23505') {
        return { success: false, error: 'Эта машина уже числится в ремонте.' };
      }

      console.error('Не удалось открыть ремонт', { carId, code: error.code });
      return { success: false, error: 'Не удалось отправить машину в ремонт. Попробуйте ещё раз.' };
    }

    // Брони на эти даты не снимаем: по требованиям решение за человеком.
    // Но автор и АХО должны узнать, что машины не будет.
    await warnAboutRepair(carId, since, until);

    revalidatePath('/cars');
    revalidatePath('/calendar');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось отправить машину в ремонт.');
  }
}

/** Убрать ремонт, который ещё не начался: его записали по ошибке. */
export async function cancelPlannedRepair(
  token: string,
  repairId: string,
): Promise<ActionResult<Car[]>> {
  try {
    await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(repairId).success) return { success: false, error: 'Непонятный ремонт.' };

    const db = getDb();
    const today = toMinskDate(new Date());

    // Удаляется только будущий период: начавшийся ремонт закрывают кнопкой
    // «Исправлено», чтобы в календаре осталось, что машина стояла.
    const { data, error } = await db
      .from('car_repairs')
      .delete()
      .eq('id', repairId)
      .gt('since', today)
      .select('id')
      .returns<{ id: string }[]>();

    if (error) {
      console.error('Не удалось отменить ремонт', { repairId, code: error.code });
      return { success: false, error: 'Не удалось отменить ремонт. Попробуйте ещё раз.' };
    }

    if ((data ?? []).length === 0) {
      return { success: false, error: 'Этот ремонт уже начался — закройте его кнопкой «Из ремонта».' };
    }

    revalidatePath('/cars');
    revalidatePath('/calendar');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось отменить ремонт.');
  }
}

/**
 * Ремонт закончен: у открытого периода проставляется дата окончания.
 *
 * Дату сначала читаем, а потом пишем, из-за ограничения базы
 * `car_repairs_check`: `until` не может быть раньше `since`. Приложение
 * открывает ремонт только с сегодняшнего дня, но в базе встречается начало
 * в будущем — так заводят ремонт скриптом или правкой в таблице. Закрыть его
 * «сегодняшним» числом нельзя, и база отвечала отказом на английском.
 * Поэтому у такого ремонта день окончания равен дню начала: период в один
 * день, а не отказ, разбираться в котором пришлось бы АХО.
 */
export async function finishRepair(token: string, carId: string): Promise<ActionResult<Car[]>> {
  try {
    await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(carId).success) return { success: false, error: 'Непонятная машина.' };

    const db = getDb();
    const today = toMinskDate(new Date());

    // Закрывается ремонт, который идёт сегодня, — и с открытым сроком, и с
    // назначенной датой окончания: снять машину с ремонта можно в любой день.
    const { data: open, error: openError } = await db
      .from('car_repairs')
      .select('id, since')
      .eq('car_id', carId)
      .lte('since', today)
      .or(`until.is.null,until.gte.${today}`)
      .order('since', { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; since: string }>();

    if (openError) {
      console.error('Не удалось прочитать запись о ремонте', { carId, code: openError.code });
      return { success: false, error: 'Не удалось прочитать запись о ремонте. Попробуйте ещё раз.' };
    }

    // Открытого ремонта нет: кнопку нажали дважды или ремонт закрыл кто-то
    // другой. Отказывать не за что — машина и так свободна.
    if (!open) {
      revalidatePath('/cars');
      return { success: true, data: await listCars() };
    }

    const { error } = await db
      .from('car_repairs')
      .update({ until: open.since > today ? open.since : today })
      .eq('id', open.id);

    if (error) {
      console.error('Не удалось закрыть ремонт', { carId, code: error.code });
      return { success: false, error: 'Не удалось закрыть ремонт. Попробуйте ещё раз.' };
    }

    revalidatePath('/cars');
    revalidatePath('/calendar');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось закрыть ремонт.');
  }
}

/**
 * Решение по замечанию или примечанию из возврата.
 *
 * `to_repair` вдобавок открывает период ремонта с текстом замечания — чтобы
 * АХО не переписывала его руками.
 */
export async function decideCarRemark(
  token: string,
  tripId: number,
  decision: RemarkDecision,
): Promise<ActionResult<Car[]>> {
  try {
    const employee = await requireRole(token, 'aho');

    const parsed = remarkSchema.safeParse({ tripId, decision });
    if (!parsed.success) return { success: false, error: 'Неверный запрос.' };

    const outcome = await decideRemark(parsed.data.tripId, parsed.data.decision, employee.id);

    if (!outcome.ok) {
      return { success: false, error: outcome.reason };
    }

    revalidatePath('/cars');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось закрыть замечание.');
  }
}
