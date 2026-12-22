import 'server-only';

import { getDb } from '@/config/supabase';
import {
  messageMyTrips,
  messageT5Condition,
  messageT5Done,
  messageT5Fuel,
  messageT5FuelPlace,
  messageT5Note,
  messageT5Odometer,
  messageT5TooLow,
} from '@/lib/bots/telegramMessages';

import { notifyAhoOdometerTooLow, notifyAhoRemark, notifyMileageTooHigh } from './notifyReturn';
import { tripLabelFrom, tripRef } from './tripLabel';

import type { DriverTripLine } from '@/lib/bots/telegramMessages';
import type { InlineButton } from '@/lib/bots/telegram';

/**
 * Возврат, который оформляет водитель в Telegram (Т5).
 *
 * Шаг разговора не хранится отдельно: он выводится из самой поездки. Одометра
 * нет — спрашиваем одометр; есть одометр, но нет оценки состояния — спрашиваем
 * состояние; есть оценка, но нет отметки о завершении — спрашиваем примечание.
 *
 * Так сделано намеренно. Отдельная таблица состояний разошлась бы с поездкой
 * при любом сбое: водитель ответил, запись о шаге не легла — и бот заново
 * спрашивает то, что уже знает. Здесь источник правды один.
 */

/** Отметка о завершении разговора. Пустое примечание от незаданного вопроса. */
const DONE_EVENT = 'driver_return_completed';
/** Отметка, что шаг о заправке пройден — отвечен или пропущен. */
const FUEL_EVENT = 'driver_return_fuel_submitted';
const FUEL_PLACE_EVENT = 'driver_return_fuel_place_submitted';

export interface DriverTripRow {
  id: number;
  route: string;
  starts_at: string;
  ends_at: string;
  status: string;
  driver_confirmation: string;
  odometer_start_km: number | null;
  odometer_end_km: number | null;
  condition_ok: boolean | null;
  fuel_liters: number | null;
  fuel_place: string | null;
  car_id: string | null;
  cars: { plate: string; model: string } | null;
  employees: { display_name: string } | null;
}

const SELECT =
  'id, route, starts_at, ends_at, status, driver_confirmation, odometer_start_km, ' +
  'odometer_end_km, condition_ok, fuel_liters, fuel_place, car_id, cars(plate, model), ' +
  'employees!trips_author_id_fkey(display_name)';

export type ReturnStep = 'odometer' | 'condition' | 'fuel' | 'fuel_place' | 'note' | 'done';

/** Реплика бота: текст и, если нужно, кнопки под ним. */
export interface BotReply {
  text: string;
  buttons?: InlineButton[];
  /** Кнопки сеткой: сетка календаря водителя. */
  rows?: InlineButton[][];
  /** Показать постоянные кнопки под полем ввода. */
  withKeyboard?: boolean;
}

/** Поездка водителя, которая сейчас в пути. */
async function activeTrip(driverId: string, expectedTripId?: number): Promise<DriverTripRow | null> {
  const query = getDb()
    .from('trips')
    .select(SELECT)
    .eq('driver_id', driverId)
    .eq('status', 'in_trip')
    .order('ends_at')
    .limit(1);
  if (expectedTripId !== undefined) query.eq('id', expectedTripId);
  const { data, error } = await query.maybeSingle<DriverTripRow>();

  if (error) {
    throw new Error(`Не удалось найти поездку водителя: ${error.message}`);
  }
  return data;
}

async function hasEvent(tripId: number, kind: string): Promise<boolean> {
  const { data, error } = await getDb()
    .from('trip_events')
    .select('trip_id')
    .eq('trip_id', tripId)
    .eq('kind', kind)
    .returns<{ trip_id: number }[]>();

  if (error) {
    console.error(`Поездка #${tripId}: не удалось прочитать отметку о возврате`, error);
    return false;
  }
  return (data ?? []).length > 0;
}

async function isCompleted(tripId: number): Promise<boolean> {
  return hasEvent(tripId, DONE_EVENT);
}

export async function returnStep(trip: DriverTripRow): Promise<ReturnStep> {
  if (trip.odometer_end_km === null) {
    return 'odometer';
  }
  if (trip.condition_ok === null) {
    return 'condition';
  }
  // Завершение проверяется раньше заправки: возврат, пройденный до появления
  // шага заправки, не должен открываться заново.
  if (await isCompleted(trip.id)) {
    return 'done';
  }
  if (!(await hasEvent(trip.id, FUEL_EVENT))) {
    return 'fuel';
  }
  // Место спрашиваем, только если заправлялись и место ещё не названо.
  if (trip.fuel_liters !== null && trip.fuel_place === null && !(await hasEvent(trip.id, FUEL_PLACE_EVENT))) {
    return 'fuel_place';
  }
  return 'note';
}

const MAX_FUEL_LITERS = 2000;

function conditionButtons(tripId: number): InlineButton[] {
  return [
    { text: 'Да', data: `return:ok:${tripId}` },
    { text: 'Есть замечание', data: `return:remark:${tripId}` },
  ];
}

function skipButton(tripId: number): InlineButton[] {
  return [{ text: 'Пропустить', data: `return:skip:${tripId}` }];
}

function fuelSkipButton(tripId: number): InlineButton[] {
  return [{ text: 'Не заправлял', data: `return:fuel_skip:${tripId}` }];
}

function placeSkipButton(tripId: number): InlineButton[] {
  return [{ text: 'Пропустить', data: `return:place_skip:${tripId}` }];
}

/** Вопрос, соответствующий текущему шагу. */
function prompt(trip: DriverTripRow, step: ReturnStep): BotReply {
  switch (step) {
    case 'odometer':
      return {
        text: messageT5Odometer(
          tripRef(trip),
          trip.odometer_start_km ?? 0,
          trip.employees?.display_name ?? null,
        ),
      };
    case 'condition':
      return {
        text: messageT5Condition(
          trip.odometer_end_km ?? 0,
          (trip.odometer_end_km ?? 0) - (trip.odometer_start_km ?? 0),
        ),
        buttons: conditionButtons(trip.id),
      };
    case 'fuel':
      return { text: messageT5Fuel(), buttons: fuelSkipButton(trip.id) };
    case 'fuel_place':
      return { text: messageT5FuelPlace(), buttons: placeSkipButton(trip.id) };
    case 'note':
      return {
        text: messageT5Note(trip.condition_ok !== false),
        buttons: trip.condition_ok !== false ? skipButton(trip.id) : undefined,
      };
    case 'done':
      return { text: messageT5Done(false) };
  }
}

/**
 * Начать или продолжить возврат. Вызывается кнопкой «Мои поездки» и
 * планировщиком в плановое время возврата.
 */
export async function askReturnStep(driverId: string, expectedTripId?: number): Promise<BotReply | null> {
  const trip = await activeTrip(driverId, expectedTripId);

  if (!trip) {
    return null;
  }

  const step = await returnStep(trip);

  if (step === 'done') {
    return {
      text: 'Показания я уже записал. Осталось сдать ключи на рецепции.',
    };
  }

  return prompt(trip, step);
}

/** Показание одометра, присланное текстом. */
export async function acceptOdometer(
  driverId: string,
  digits: string,
): Promise<BotReply | null> {
  const trip = await activeTrip(driverId);

  if (!trip || (await returnStep(trip)) !== 'odometer') {
    return null;
  }

  const value = Number(digits);
  const start = trip.odometer_start_km ?? 0;

  if (value < start) {
    await notifyAhoOdometerTooLow(trip.id, value, { driverId });
    return { text: messageT5TooLow(start) };
  }

  const db = getDb();

  const { error } = await db
    .from('trips')
    .update({ odometer_end_km: value, updated_at: new Date().toISOString() })
    .eq('id', trip.id)
    .eq('status', 'in_trip');

  if (error) {
    console.error(`Поездка #${trip.id}: не удалось записать одометр водителя`, error);
    return { text: 'Не получилось записать. Попробуйте отправить число ещё раз.' };
  }

  const { error: readingError } = await db.from('odometer_readings').insert({
    trip_id: trip.id,
    car_id: trip.car_id,
    kind: 'return',
    value_km: value,
    entered_by_driver: driverId,
  });

  if (readingError) {
    console.error(`Поездка #${trip.id}: показание не попало в историю`, readingError);
  }

  // Та же проверка, что во вкладке: большой пробег — К19 в АХО и рецепцию.
  try {
    await notifyMileageTooHigh(trip.id, { driverId });
  } catch (notifyError) {
    console.error(`Поездка #${trip.id}: К19 о большом пробеге не отправлена`, notifyError);
  }

  return {
    text: messageT5Condition(value, value - start),
    buttons: conditionButtons(trip.id),
  };
}

/** Ответ на «Всё в порядке с машиной?». */
export async function acceptCondition(
  driverId: string,
  conditionOk: boolean,
  tripId: number,
): Promise<BotReply | null> {
  const trip = await activeTrip(driverId, tripId);

  if (!trip || (await returnStep(trip)) !== 'condition') {
    return null;
  }

  const { data: saved, error } = await getDb()
    .from('trips')
    .update({ condition_ok: conditionOk, updated_at: new Date().toISOString() })
    .eq('id', trip.id)
    .eq('driver_id', driverId)
    .eq('status', 'in_trip')
    .is('condition_ok', null)
    .not('odometer_end_km', 'is', null)
    .select('id')
    .maybeSingle<{ id: number }>();

  if (error) {
    console.error(`Поездка #${trip.id}: не удалось записать состояние`, error);
    return { text: 'Не получилось записать. Нажмите кнопку ещё раз.' };
  }
  if (!saved) return null;

  return prompt(trip, 'fuel');
}

/**
 * Ответ на вопрос о заправке — числом литров («35», «35,5», «35 л») или
 * кнопкой «Не заправлял». Отметка о прохождении шага ставится в журнал
 * поездки в обоих случаях, иначе бот спрашивал бы повторно. Если водитель
 * по привычке дописал место через запятую, оно тоже записывается, и вопрос
 * о месте уже не задаётся.
 */
export async function acceptFuel(
  driverId: string,
  text: string,
  expectedTripId?: number,
): Promise<BotReply | null> {
  const trip = await activeTrip(driverId, expectedTripId);

  if (!trip || (await returnStep(trip)) !== 'fuel') {
    return null;
  }

  const trimmed = text.trim();
  let fuelLiters: number | null = null;
  let fuelPlace: string | null = null;

  if (trimmed) {
    // «35,5» — десятичная запятая, «35, АЗС» — литры и место: разделитель
    // места — запятая, после которой не цифра.
    const match = /^(\d+(?:[.,]\d+)?)(?:\s*л[а-яё.]*)?(?:\s*[,;]\s*([\s\S]+))?$/i.exec(trimmed);
    const liters = match ? Number(match[1].replace(',', '.')) : NaN;
    if (!Number.isFinite(liters) || liters <= 0 || liters > MAX_FUEL_LITERS) {
      return { text: 'Не могу разобрать литры. Напишите только число, например «35» или «35,5», или нажмите кнопку «Не заправлял».' };
    }
    fuelLiters = Math.round(liters * 10) / 10;
    fuelPlace = match?.[2]?.trim().slice(0, 200) || null;
  }

  const { error } = await getDb()
    .from('trips')
    .update({ fuel_liters: fuelLiters, fuel_place: fuelPlace, updated_at: new Date().toISOString() })
    .eq('id', trip.id)
    .eq('driver_id', driverId)
    .eq('status', 'in_trip');

  if (error) {
    console.error(`Поездка #${trip.id}: не удалось записать заправку`, error);
    return { text: 'Не получилось записать. Попробуйте ещё раз.' };
  }

  const { error: eventError } = await getDb().from('trip_events').insert({
    trip_id: trip.id,
    kind: FUEL_EVENT,
    payload: { fuel_liters: fuelLiters, fuel_place: fuelPlace },
    actor_driver: driverId,
  });

  if (eventError) {
    console.error(`Поездка #${trip.id}: отметка о заправке не записана`, eventError);
    return { text: 'Не получилось записать. Попробуйте ещё раз.' };
  }

  return prompt(
    { ...trip, fuel_liters: fuelLiters, fuel_place: fuelPlace },
    fuelLiters !== null && fuelPlace === null ? 'fuel_place' : 'note',
  );
}

/** Место заправки — текстом или кнопкой «Пропустить». */
export async function acceptFuelPlace(
  driverId: string,
  text: string,
  expectedTripId?: number,
): Promise<BotReply | null> {
  const trip = await activeTrip(driverId, expectedTripId);

  if (!trip || (await returnStep(trip)) !== 'fuel_place') {
    return null;
  }

  const place = text.trim().slice(0, 200) || null;

  if (place) {
    const { error } = await getDb()
      .from('trips')
      .update({ fuel_place: place, updated_at: new Date().toISOString() })
      .eq('id', trip.id)
      .eq('driver_id', driverId)
      .eq('status', 'in_trip');

    if (error) {
      console.error(`Поездка #${trip.id}: не удалось записать место заправки`, error);
      return { text: 'Не получилось записать. Попробуйте ещё раз.' };
    }
  }

  const { error: eventError } = await getDb().from('trip_events').insert({
    trip_id: trip.id,
    kind: FUEL_PLACE_EVENT,
    payload: { fuel_place: place },
    actor_driver: driverId,
  });

  if (eventError) {
    console.error(`Поездка #${trip.id}: отметка о месте заправки не записана`, eventError);
    return { text: 'Не получилось записать. Попробуйте ещё раз.' };
  }

  return prompt(trip, 'note');
}

/**
 * Примечание — текстом или пропуском. Это последний шаг: здесь ставится
 * отметка о завершении и уходит К10, если есть что передать в АХО.
 */
export async function acceptNote(driverId: string, note: string, expectedTripId?: number): Promise<BotReply | null> {
  const trip = await activeTrip(driverId, expectedTripId);

  if (!trip || (await returnStep(trip)) !== 'note') {
    return null;
  }

  const trimmed = note.trim();
  if (!trimmed && trip.condition_ok === false) {
    return { text: 'Опишите, какое замечание есть к машине.' };
  }
  const { data: completed, error } = await getDb().rpc('complete_driver_return', {
    p_trip_id: trip.id,
    p_driver: driverId,
    p_note: trimmed,
  });

  if (error) {
    console.error(`Поездка #${trip.id}: не удалось завершить возврат водителем`, error);
    return { text: 'Не получилось записать. Попробуйте ещё раз.' };
  }
  if (completed !== true) return null;

  // К10 уходит и на замечание, и на примечание: АХО решает, что делать.
  if (trip.condition_ok === false || trimmed) {
    await notifyAhoRemark(trip.id, { driverId });
  }

  return { text: messageT5Done(Boolean(trimmed)) };
}

/** Кнопка «Мои поездки»: что сейчас за водителем. */
export async function listDriverTrips(driverId: string): Promise<BotReply> {
  const { data, error } = await getDb()
    .from('trips')
    .select(SELECT)
    .eq('driver_id', driverId)
    .in('status', ['booked', 'docs_ready', 'in_trip'])
    .order('starts_at')
    .returns<DriverTripRow[]>();

  if (error) {
    throw new Error(`Не удалось прочитать поездки водителя: ${error.message}`);
  }

  const trips = data ?? [];

  const lines: DriverTripLine[] = trips.map((trip) => ({
    tripId: trip.id,
    startsAt: trip.starts_at,
    endsAt: trip.ends_at,
    route: trip.route,
    carLabel: trip.cars ? `${trip.cars.model} ${trip.cars.plate}` : null,
    status:
      trip.status === 'in_trip'
        ? 'в пути'
        : trip.driver_confirmation === 'confirmed'
          ? 'подтверждена'
          : 'ожидает подтверждения',
  }));

  const inTrip = trips.find((trip) => trip.status === 'in_trip');

  if (!inTrip) {
    // Заодно обновляем постоянные кнопки под полем ввода: Telegram помнит
    // последние присланные, и у водителя, подключённого до появления
    // календаря, второй кнопки иначе не появится.
    return { text: messageMyTrips(lines), withKeyboard: true };
  }

  // Из этого же сообщения водитель начинает возврат: отдельную команду искать
  // не нужно.
  return {
    text: messageMyTrips(lines),
    buttons: [
      {
        text: `Оформить возврат · ${tripLabelFrom(inTrip.id, inTrip.starts_at, inTrip.ends_at)}`,
        data: `return:start:${inTrip.id}`,
      },
    ],
  };
}
