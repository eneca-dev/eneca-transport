import { z } from 'zod';

import { readAsEmployee, RequestError } from '@/lib/auth/bearer';
import { listCarOptions, listDriverOptions } from '@/modules/trips/availability';
import { fromMinskInput } from '@/modules/trips/booking';

import type { TripOptions } from '@/modules/trips/actions';

/**
 * Что свободно на выбранные даты — шаг 2 новой заявки.
 *
 * GET, а не Server Action: форма спрашивает занятость заранее, пока человек
 * дописывает маршрут и цель, и этот запрос не должен вставать в общую очередь
 * действий. Бронь всё равно проверяет база при «Отправить».
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const INVALID = 'Проверьте даты и время поездки.';

const periodSchema = z.object({
  startDate: z.string().regex(DATE, INVALID),
  startTime: z.string().regex(TIME, INVALID),
  endDate: z.string().regex(DATE, INVALID),
  endTime: z.string().regex(TIME, INVALID),
});

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;

  return readAsEmployee(
    request,
    async (): Promise<TripOptions> => {
      const parsed = periodSchema.safeParse(Object.fromEntries(params));
      if (!parsed.success) {
        throw new RequestError(INVALID);
      }
      const { startDate, startTime, endDate, endTime } = parsed.data;

      const startsAt = fromMinskInput(startDate, startTime);
      const endsAt = fromMinskInput(endDate, endTime);

      if (!startsAt || !endsAt) {
        throw new RequestError(INVALID);
      }
      if (endsAt <= startsAt) {
        throw new RequestError('Возврат должен быть позже выезда.');
      }

      const [cars, drivers] = await Promise.all([
        listCarOptions(startsAt, endsAt),
        listDriverOptions(startsAt, endsAt),
      ]);
      return { cars, drivers };
    },
    'Не удалось проверить занятость.',
  );
}
