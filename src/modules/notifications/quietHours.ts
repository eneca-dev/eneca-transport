import { WORK_DAY_START_HOUR } from '@/config/app';

import {
  fromMinskInput,
  isMinskWeekend,
  isMinskWorkingTime,
  minskHour,
  toMinskDate,
} from '@/modules/trips/booking';

/**
 * Когда сообщение по сроку можно отправить.
 *
 * Планировщик ходит круглосуточно, и срок наступает когда наступает: возврат
 * в 21:00, напоминание у заявки, заведённой в полночь, несданные ключи в
 * субботу. Сообщение, пришедшее ночью или в выходной, всё равно будет
 * выполнено в рабочий день — разбудит оно сегодня.
 *
 * Условие одно для всех таких сообщений: рабочее время, то есть
 * `isMinskWorkingTime` — будни с 9:00 до 17:00. Отдельного понятия здесь нет
 * намеренно, иначе их станет два и они разойдутся.
 *
 * Сообщения по действию человека сюда не относятся: их вызвал тот, кто прямо
 * сейчас работает, и ответ ему нужен сразу.
 *
 * Обращений к базе здесь нет: это арифметика часов и выходных, она ошибается
 * молча и проверяться должна без приложения.
 */

const DAY_MS = 24 * 3_600_000;

/**
 * Ближайший момент, когда сообщение можно отправить.
 *
 * Сам момент, если он в рабочем времени, иначе начало ближайшего рабочего
 * дня. Нужно не для отправки, а для отсчёта: повтор просьбы о возврате
 * считается от того, когда ушла первая, а не от планового времени.
 */
export function nextNotifyMoment(at: Date): Date {
  if (isMinskWorkingTime(at)) {
    return at;
  }

  // Утром буднего дня ждём девяти часов того же дня, иначе — следующего, и
  // дальше пропускаем выходные. Семи шагов хватает с любого дня недели.
  const earlyToday = !isMinskWeekend(at) && minskHour(at) < WORK_DAY_START_HOUR;
  let probe = earlyToday ? at : new Date(at.getTime() + DAY_MS);

  for (let step = 0; step < 7 && isMinskWeekend(probe); step += 1) {
    probe = new Date(probe.getTime() + DAY_MS);
  }

  const start = fromMinskInput(
    toMinskDate(probe),
    `${String(WORK_DAY_START_HOUR).padStart(2, '0')}:00`,
  );

  if (!start) {
    throw new Error(`Не удалось определить начало рабочего дня после ${at.toISOString()}`);
  }

  return start;
}
