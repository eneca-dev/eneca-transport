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
 * Пробег без поездки вносится текущим показанием одометра; сколько
 * прибавилось, считает функция базы под блокировкой машины. `null` — показание
 * не меняли (снятие с ремонта, машина своим ходом не ездила).
 */
const mileageSchema = z.object({
  odometerKm: z
    .number({ error: 'Укажите показание одометра' })
    .int('Только целое число километров')
    .min(0, 'Не может быть отрицательным')
    .max(10_000_000, 'Слишком большое значение')
    .nullable(),
  note: z.string().trim().max(200, 'Слишком длинное пояснение').optional(),
});

export type MileageInput = z.infer<typeof mileageSchema>;

const MILEAGE_REFUSAL: Record<string, string> = {
  bad_km: 'Проверьте показание: прибавка больше 100 000 км.',
  not_found: 'Машина не найдена.',
  no_odometer: 'У машины не указан одометр — сначала укажите его в «Изменить».',
  car_in_trip: 'Машина сейчас в поездке. Пробег можно добавить после того, как её примут.',
  unchanged: 'Показание совпадает с текущим — добавлять нечего.',
};

/**
 * Записать новое показание и, если просили, снять машину с ремонта — одной
 * функцией базы: одометр, показание и закрытие ремонта меняются вместе или никак.
 */
async function applyMileage(
  carId: string,
  employeeId: string,
  input: MileageInput,
  finishRepair: boolean,
): Promise<ActionResult<Car[]>> {
  const { data, error } = await getDb().rpc('add_car_mileage', {
    p_car: carId,
    p_actor: employeeId,
    p_odometer_km: input.odometerKm,
    p_note: input.note ?? '',
    p_finish_repair: finishRepair,
    p_today: toMinskDate(new Date()),
  });

  if (error) {
    console.error('Пробег не записан', { carId, code: error.code });
    return { success: false, error: 'Не получилось сохранить. Попробуйте ещё раз.' };
  }

  const result = data as { status?: string; odometer_km?: number } | null;
  const status = result?.status;
  if (status === 'below_current') {
    // Показание меньше текущего — опечатка или одометр уже обновили, пока
    // форма была открыта. Называем текущее значение, чтобы было с чем сверить.
    const current = result?.odometer_km?.toLocaleString('ru-RU') ?? '—';
    return {
      success: false,
      error: `Показание меньше текущего (${current} км). Проверьте цифры.`,
    };
  }
  if (status !== 'ok') {
    return { success: false, error: MILEAGE_REFUSAL[status ?? ''] ?? 'Не получилось сохранить.' };
  }

  revalidatePath('/cars');
  revalidatePath('/calendar');
  revalidatePath('/history');
  return { success: true, data: await listCars() };
}

/**
 * Ремонт закончен: у идущего периода проставляется сегодняшняя дата окончания,
 * а если показание одометра указали — пробег в ремонт и обратно записывается.
 *
 * Если идущего ремонта нет — кнопку нажали дважды или его закрыл кто-то
 * другой, — отказывать не за что: машина и так свободна, пробег записывается.
 */
export async function finishRepair(
  token: string,
  carId: string,
  input: MileageInput = { odometerKm: null },
): Promise<ActionResult<Car[]>> {
  try {
    const employee = await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(carId).success) return { success: false, error: 'Непонятная машина.' };

    const parsed = mileageSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    return await applyMileage(carId, employee.id, parsed.data, true);
  } catch (error) {
    return failure(error, 'Не удалось закрыть ремонт.');
  }
}

/** «Добавить пробег»: машина ездила без поездки, например в ремонт и обратно. */
export async function addCarMileage(
  token: string,
  carId: string,
  input: MileageInput,
): Promise<ActionResult<Car[]>> {
  try {
    const employee = await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(carId).success) return { success: false, error: 'Непонятная машина.' };

    const parsed = mileageSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }
    if (parsed.data.odometerKm === null) {
      return { success: false, error: 'Укажите показание одометра.' };
    }

    return await applyMileage(carId, employee.id, parsed.data, false);
  } catch (error) {
    return failure(error, 'Не удалось добавить пробег.');
  }
}

interface RepairRecord {
  id: string;
  car_id: string;
  since: string;
  until: string | null;
}

/**
 * «Изменить срок» ремонта — из календаря и из справочника машин.
 *
 * У начавшегося ремонта меняется только окончание, и не раньше сегодняшнего
 * дня: закончить ремонт сегодня — это «Из ремонта», а прошлое переписывать
 * нельзя, по нему видно, что машина стояла. У будущего ремонта меняются обе
 * даты. Брони, которые задел новый срок, получают К13, как при открытии.
 */
export async function changeRepairTerm(
  token: string,
  repairId: string,
  input: RepairInput,
): Promise<ActionResult<Car[]>> {
  try {
    await requireRole(token, 'aho');
    if (!recordIdSchema.safeParse(repairId).success) return { success: false, error: 'Непонятный ремонт.' };

    const parsed = repairSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    const db = getDb();
    const today = toMinskDate(new Date());

    const { data: repair, error: readError } = await db
      .from('car_repairs')
      .select('id, car_id, since, until')
      .eq('id', repairId)
      .maybeSingle<RepairRecord>();

    if (readError || !repair) {
      return { success: false, error: 'Ремонт не найден — возможно, его уже сняли.' };
    }
    if (repair.until !== null && repair.until < today) {
      return { success: false, error: 'Этот ремонт уже закончился — менять его срок нельзя.' };
    }

    const started = repair.since <= today;
    const since = started ? repair.since : parsed.data.since;
    const until = parsed.data.until;

    if (!started && since < today) {
      return { success: false, error: 'Начало ремонта не может быть в прошлом.' };
    }
    if (until !== null && until < today) {
      return {
        success: false,
        error: 'Окончание не может быть в прошлом. Чтобы закончить ремонт сегодня, нажмите «Из ремонта».',
      };
    }
    if (until !== null && until < since) {
      return { success: false, error: 'Ремонт не может закончиться раньше, чем начался.' };
    }

    // Другие ремонты этой машины на те же дни — как при открытии ремонта.
    const { data: others, error: othersError } = await db
      .from('car_repairs')
      .select('since, until')
      .eq('car_id', repair.car_id)
      .neq('id', repairId)
      .or(`until.is.null,until.gte.${since}`)
      .returns<{ since: string; until: string | null }[]>();

    if (othersError) {
      return { success: false, error: 'Не удалось проверить ремонты. Попробуйте ещё раз.' };
    }
    if ((others ?? []).some((row) => until === null || row.since <= until)) {
      return {
        success: false,
        error: 'На эти даты у машины уже записан другой ремонт. Сначала уберите его.',
      };
    }

    // Запись с условием на прежний срок: два человека, поменявшие срок
    // одновременно, не перепишут друг друга молча.
    let update = db
      .from('car_repairs')
      .update({ since, until })
      .eq('id', repairId)
      .eq('since', repair.since);
    update = repair.until === null ? update.is('until', null) : update.eq('until', repair.until);

    const { data: saved, error } = await update.select('id').returns<{ id: string }[]>();

    if (error) {
      if (error.code === '23505') {
        return { success: false, error: 'У машины уже есть ремонт без срока — второй открыть нельзя.' };
      }
      console.error('Срок ремонта не сохранён', { repairId, code: error.code });
      return { success: false, error: 'Не удалось сохранить срок. Попробуйте ещё раз.' };
    }
    if ((saved ?? []).length === 0) {
      return { success: false, error: 'Ремонт только что изменили. Обновите экран.' };
    }

    // Ключ К13 содержит срок: новый срок — новое сообщение, тот же — без повтора.
    await warnAboutRepair(repair.car_id, since, until);

    revalidatePath('/cars');
    revalidatePath('/calendar');
    return { success: true, data: await listCars() };
  } catch (error) {
    return failure(error, 'Не удалось изменить срок ремонта.');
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
