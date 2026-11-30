import { NO_DRIVER_ASK_HOURS, REMINDER_EVE_HOUR, WORK_DAY_START_HOUR } from '@/config/app';

import {
  fromMinskInput,
  isMinskWeekend,
  isMinskWorkingTime,
  minskHour,
  toMinskDate,
} from './booking';

/**
 * Когда спрашивать автора, что делать без водителя (К16).
 *
 * Здесь нет обращений к базе намеренно: это арифметика часов и выходных,
 * она ошибается молча — вопрос уходит ночью или вовсе после выезда, — и
 * проверяться должна без приложения.
 *
 * Сама задача такая. Вопрос «поедете без водителя или отменить» имеет смысл
 * только до выезда, и только когда человек может его прочитать. Два часа до
 * выезда — хорошая мера для поездки в середине дня, но для выезда в 07:00 они
 * приходятся на ночь. Отложить до девяти утра нельзя: машина должна была
 * уехать в семь. Значит спрашивать надо вечером предыдущего рабочего дня —
 * тогда же, когда уходит К5 «завтра поездка».
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Начало следующего рабочего дня по Минску. Выходные пропускаются. */
export function nextWorkingStart(now: Date): Date {
  let probe = new Date(now.getTime() + DAY_MS);

  // Семи шагов хватает на любые выходные: дальше суббота и воскресенье
  // кончаются при любом дне недели, с которого начали.
  for (let step = 0; step < 7 && isMinskWeekend(probe); step += 1) {
    probe = new Date(probe.getTime() + DAY_MS);
  }

  const start = fromMinskInput(
    toMinskDate(probe),
    `${String(WORK_DAY_START_HOUR).padStart(2, '0')}:00`,
  );

  if (!start) {
    throw new Error(`Не удалось определить начало рабочего дня после ${now.toISOString()}`);
  }

  return start;
}

/**
 * До какого времени выезда спрашивать прямо сейчас. `null` — не спрашивать.
 *
 * Вне рабочего времени не спрашиваем вовсе: ночью автор спит, а решение
 * «поеду без водителя» требует от него сборов, а не кнопки.
 *
 * В рабочее время берём обычное окно — два часа до выезда. Но вечером берём
 * всё, что выедет до того, как мы сможем спросить снова: иначе ранний выезд
 * провалится в промежуток между концом рабочего дня и своим выездом, и вопрос
 * придёт, когда машина уже должна быть в пути. В пятницу вечером так же
 * забираются выезды субботы, воскресенья и утра понедельника.
 */
export function noDriverAskUntil(now: Date): Date | null {
  if (!isMinskWorkingTime(now)) {
    return null;
  }

  const soon = new Date(now.getTime() + NO_DRIVER_ASK_HOURS * HOUR_MS);

  if (minskHour(now) < REMINDER_EVE_HOUR) {
    return soon;
  }

  // Когда снова сможем задать вопрос: начало следующего рабочего дня плюс те
  // же два часа. Всё, что выедет раньше, надо спросить сегодня.
  const resume = new Date(nextWorkingStart(now).getTime() + NO_DRIVER_ASK_HOURS * HOUR_MS);

  return resume > soon ? resume : soon;
}
