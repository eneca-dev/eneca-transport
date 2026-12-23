import { useEffect, useMemo } from 'react';

import { readApi } from '@/lib/readApi';

import type { ActionResult } from '@/lib/types';
import type { TripOptions } from './actions';

/**
 * Свободные машины и водители для шага 2 — заранее и всегда свежие.
 *
 * Как только на шаге 1 заданы даты, занятость запрашивается фоном, пока
 * человек дописывает маршрут, договор и цель. По «Далее» этот ответ
 * показывается сразу (`ready`), и одновременно уходит свежий запрос
 * (`fresh`) — через долю секунды на экране занятость на момент нажатия.
 * Окончательно бронь всё равно проверяет база при «Отправить».
 *
 * Пока форма заполняется, фоновый ответ освежается в паузах набора не чаще
 * раза в минуту.
 */

export interface TripPeriod {
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
}

type OptionsResult = ActionResult<TripOptions>;

/** Фоном обновляем, если ответ старше. */
const REFRESH_MS = 60_000;
/** Старше — не показываем даже на долю секунды: слишком многое могло измениться. */
const SHOW_MS = 10 * 60_000;
/** Пауза в наборе, после которой спрашиваем. */
const PAUSE_MS = 600;

interface Entry {
  key: string;
  at: number;
  promise: Promise<OptionsResult>;
  /** Пришедший успешный ответ — его можно показать сразу. */
  data?: TripOptions;
}

const keyOf = (period: TripPeriod) =>
  `${period.startDate}T${period.startTime}|${period.endDate}T${period.endTime}`;

export interface OptionsCache {
  /** Тот же период и не старше `maxAgeMs` — прежний запрос (даже ещё в пути), иначе новый. */
  get: (wanted: TripPeriod, maxAgeMs: number) => Promise<OptionsResult>;
  /** Уже пришедший ответ за этот период, не старше `maxAgeMs`, или null. */
  ready: (wanted: TripPeriod, maxAgeMs: number) => TripOptions | null;
}

/** Один запомненный ответ. Ошибку не храним: следующее нажатие спросит снова. */
export function optionsCache(
  request: (period: TripPeriod) => Promise<OptionsResult>,
  now: () => number = Date.now,
): OptionsCache {
  let last: Entry | null = null;

  return {
    get(wanted, maxAgeMs) {
      const key = keyOf(wanted);
      if (last && last.key === key && now() - last.at < maxAgeMs) {
        return last.promise;
      }

      const entry: Entry = { key, at: now(), promise: request(wanted) };
      last = entry;
      void entry.promise.then((result) => {
        if (result.success) {
          entry.data = result.data;
        } else if (last === entry) {
          last = null;
        }
      });
      return entry.promise;
    },

    ready(wanted, maxAgeMs) {
      if (!last || last.key !== keyOf(wanted) || now() - last.at >= maxAgeMs) {
        return null;
      }
      return last.data ?? null;
    },
  };
}

export function useTripOptions(
  getToken: () => Promise<string>,
  period: TripPeriod,
  /** Даты заданы верно и форма на шаге 1. */
  enabled: boolean,
  /** Меняется при любой правке формы: пауза после неё — повод освежить ответ. */
  activity: unknown,
) {
  const cache = useMemo(
    () =>
      optionsCache(async (wanted): Promise<OptionsResult> => {
        try {
          const query = new URLSearchParams({ ...wanted }).toString();
          return await readApi<TripOptions>(`/api/trips/options?${query}`, await getToken());
        } catch {
          return { success: false, error: 'Не удалось связаться с сервером. Попробуйте ещё раз.' };
        }
      }),
    [getToken],
  );

  const { startDate, startTime, endDate, endTime } = period;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const timer = setTimeout(() => {
      void cache.get({ startDate, startTime, endDate, endTime }, REFRESH_MS);
    }, PAUSE_MS);
    return () => clearTimeout(timer);
  }, [enabled, cache, startDate, startTime, endDate, endTime, activity]);

  return {
    /** Заранее полученный ответ, чтобы показать шаг 2 сразу; null — ждать `fresh`. */
    ready: (wanted: TripPeriod) => cache.ready(wanted, SHOW_MS),
    /** Занятость на этот момент — всегда новый запрос. */
    fresh: (wanted: TripPeriod) => cache.get(wanted, 0),
  };
}

export interface CheckedChoice {
  carId: string | null;
  driverId: string | null;
  carTaken: boolean;
  driverTaken: boolean;
}

/**
 * Выбор после свежего ответа: машина или водитель, которых в нём больше нет
 * среди свободных, считаются невыбранными — экран просит выбрать других.
 */
export function checkChoice(
  options: TripOptions | null,
  carId: string | null,
  driverId: string | null,
  needsDriver: boolean,
): CheckedChoice {
  const car = options?.cars.find((item) => item.id === carId) ?? null;
  const carTaken = carId !== null && (car === null || car.blocked !== null);
  const driver = options?.drivers.find((item) => item.id === driverId) ?? null;
  const driverTaken =
    needsDriver && driverId !== null && (driver === null || driver.blocked !== null);
  return {
    carId: carTaken ? null : carId,
    driverId: driverTaken ? null : driverId,
    carTaken,
    driverTaken,
  };
}
