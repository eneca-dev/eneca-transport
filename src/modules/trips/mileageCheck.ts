import { toMinskDate } from './booking';

/**
 * Не слишком ли большой пробег получается за поездку.
 *
 * Обращений к базе нет: одну и ту же проверку делают форма возврата, чтобы
 * спросить сразу, и сервер — чтобы предупредить АХО и рецепцию.
 *
 * Это вопрос, а не запрет. Неверным бывает и начальное показание: у Polo 14.12
 * вышло 180 422 км за день, и кто из двух чисел ошибся, по форме не узнать.
 * При запрете человек не смог бы сдать машину из-за чужой опечатки.
 */

/**
 * Предел на каждый день поездки (решение 17.12): по Минску 200 км, в область
 * 600 км. Считается на день, а не на поездку: трёхдневная поездка в Брест и
 * обратно законно даёт больше 600 км, и предупреждение по ней было бы ложным.
 */
export const MILEAGE_LIMIT_KM_PER_DAY = { minsk: 200, region: 600 } as const;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface MileageFacts {
  odometerStartKm: number | null;
  odometerEndKm: number;
  keysIssuedAt: string | null;
  /** По Минску документы не нужны — по этому признаку и выбирается предел. */
  needsDocuments: boolean;
}

export interface MileageExcess {
  distanceKm: number;
  limitKm: number;
  days: number;
}

/** Превышение или `null`, если пробег правдоподобен. */
export function mileageExcess(trip: MileageFacts, now: Date): MileageExcess | null {
  if (trip.odometerStartKm === null || trip.keysIssuedAt === null) {
    return null;
  }

  // Считаются минские сутки, включая день выдачи: выехали вечером, вернулись
  // утром — это два дня за рулём, а не половина одного.
  const issued = Date.parse(toMinskDate(new Date(trip.keysIssuedAt)));
  const returned = Date.parse(toMinskDate(now));
  const days = Math.max(Math.round((returned - issued) / DAY_MS) + 1, 1);

  const perDay = trip.needsDocuments
    ? MILEAGE_LIMIT_KM_PER_DAY.region
    : MILEAGE_LIMIT_KM_PER_DAY.minsk;
  const limitKm = days * perDay;
  const distanceKm = trip.odometerEndKm - trip.odometerStartKm;

  return distanceKm > limitKm ? { distanceKm, limitKm, days } : null;
}

/** «больше 600 км за 1 день по области» — для текстов и карточек. */
export function mileageLimitText(excess: MileageExcess, needsDocuments: boolean): string {
  const where = needsDocuments ? 'в область' : 'по Минску';
  const days = excess.days === 1 ? 'за день' : `за ${excess.days} дн.`;
  return `обычно не больше ${excess.limitKm.toLocaleString('ru-RU')} км ${days} ${where}`;
}

/** Текст предупреждения тому, кто вносит показание, или `null`. */
export function mileageWarning(trip: MileageFacts, now: Date): string | null {
  const excess = mileageExcess(trip, now);

  if (!excess) {
    return null;
  }

  return (
    `Получается ${excess.distanceKm.toLocaleString('ru-RU')} км за поездку — ` +
    `${mileageLimitText(excess, trip.needsDocuments)}. ` +
    `При выдаче было ${(trip.odometerStartKm ?? 0).toLocaleString('ru-RU')} км. ` +
    'Сверьте показание с приборной панелью.'
  );
}
