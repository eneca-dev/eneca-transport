import { toMinskDate } from './booking';

/**
 * Не слишком ли большой пробег получается за поездку.
 *
 * Обращений к базе нет: одну и ту же проверку делают форма возврата, чтобы
 * спросить сразу, и сервер — для карточки Teams, где формы нет.
 *
 * Это вопрос, а не запрет. Неверным бывает и начальное показание: у Polo 14.12
 * вышло 180 422 км за день, и кто из двух чисел ошибся, по форме не узнать.
 * При запрете человек не смог бы сдать машину из-за чужой опечатки.
 */

/** Больше этого за день поездки — переспрашиваем. */
const DAILY_LIMIT_KM = { minsk: 300, region: 1000 };

const DAY_MS = 24 * 60 * 60 * 1000;

interface MileageFacts {
  odometerStartKm: number | null;
  odometerEndKm: number;
  keysIssuedAt: string | null;
  /** По Минску документы не нужны — по этому признаку и выбирается предел. */
  needsDocuments: boolean;
}

/** Текст предупреждения или `null`, если пробег правдоподобен. */
export function mileageWarning(trip: MileageFacts, now: Date): string | null {
  if (trip.odometerStartKm === null || trip.keysIssuedAt === null) {
    return null;
  }

  // Считаются минские сутки, включая день выдачи: выехали вечером, вернулись
  // утром — это два дня за рулём, а не половина одного.
  const issued = Date.parse(toMinskDate(new Date(trip.keysIssuedAt)));
  const returned = Date.parse(toMinskDate(now));
  const days = Math.max(Math.round((returned - issued) / DAY_MS) + 1, 1);

  const limit = days * (trip.needsDocuments ? DAILY_LIMIT_KM.region : DAILY_LIMIT_KM.minsk);
  const distance = trip.odometerEndKm - trip.odometerStartKm;

  if (distance <= limit) {
    return null;
  }

  return (
    `Получается ${distance.toLocaleString('ru-RU')} км за поездку — это слишком много. ` +
    `При выдаче было ${trip.odometerStartKm.toLocaleString('ru-RU')} км. ` +
    'Сверьте показание с приборной панелью.'
  );
}
