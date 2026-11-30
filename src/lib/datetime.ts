import { APP_TIMEZONE } from '@/config/app';

/**
 * Даты и время в минском времени — одним набором на всё приложение.
 *
 * Собрано в одном месте не ради краткости: форматирование разъезжается само.
 * Один экран показывал бы «25.11, 07:00», другой «25.11 07:00», третий —
 * московское время, если бы кто-то забыл указать зону.
 *
 * Запятую, которую русская локаль ставит между датой и временем, убираем:
 * в диапазоне «25.11, 07:00 – 26.11, 19:00» она сбивает чтение.
 */

const full = new Intl.DateTimeFormat('ru-RU', {
  timeZone: APP_TIMEZONE,
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function part(date: Date, type: Intl.DateTimeFormatPartTypes): string {
  return full.formatToParts(date).find((item) => item.type === type)?.value ?? '';
}

/** «25.11» */
export function formatDay(date: Date): string {
  return `${part(date, 'day')}.${part(date, 'month')}`;
}

/** «07:00» */
export function formatTime(date: Date): string {
  return `${part(date, 'hour')}:${part(date, 'minute')}`;
}

/** «25.11 07:00» */
export function formatMoment(date: Date): string {
  return `${formatDay(date)} ${formatTime(date)}`;
}

const isoDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Винительный падеж: «в среду», но «во вторник». */
const AHEAD_WEEKDAY = [
  'В воскресенье',
  'В понедельник',
  'Во вторник',
  'В среду',
  'В четверг',
  'В пятницу',
  'В субботу',
];

/**
 * Начало напоминания о будущем выезде: «Завтра», «В понедельник».
 *
 * Слово «завтра» было вписано в К5 и Т3 намертво, пока напоминание уходило
 * ровно за сутки. Теперь в пятницу в 17:00 оно говорит и о субботе, и о
 * понедельнике — а «завтра» в понедельничной карточке будет неправдой.
 *
 * Считаются минские сутки, а не часы между моментами: выезд через двадцать
 * часов может быть и завтра, и послезавтра.
 */
export function formatWhenAhead(now: Date, moment: Date): string {
  const from = new Date(`${isoDay.format(now)}T00:00:00Z`);
  const to = new Date(`${isoDay.format(moment)}T00:00:00Z`);
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000);

  if (days <= 0) {
    return 'Сегодня';
  }
  if (days === 1) {
    return 'Завтра';
  }

  return AHEAD_WEEKDAY[to.getUTCDay()];
}

/** «25.11 07:00 – 26.11 19:00» */
export function formatPeriod(from: Date, to: Date): string {
  return `${formatMoment(from)} – ${formatMoment(to)}`;
}

/**
 * Названия месяца и дня для календаря водителя.
 *
 * Здесь на входе не момент, а календарная дата — «2026-11» или «2026-11-25».
 * Она уже минская, переводить её некуда, поэтому разбирается как UTC-полночь:
 * иначе 1 ноября превратилось бы в 31 октября.
 */
const monthParts = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

const dayParts = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

function pick(
  formatter: Intl.DateTimeFormat,
  value: string,
  type: Intl.DateTimeFormatPartTypes,
): string {
  return formatter.formatToParts(new Date(`${value}T00:00:00Z`)).find((p) => p.type === type)
    ?.value ?? '';
}

/** «ноябрь 2026» из «2026-11». Русская локаль дописывает «г.» — она лишняя. */
export function formatMonthLabel(month: string): string {
  const first = `${month}-01`;
  return `${pick(monthParts, first, 'month')} ${pick(monthParts, first, 'year')}`;
}

/** «25 ноября, среда» из «2026-11-25». */
export function formatDateLabel(day: string): string {
  return `${pick(dayParts, day, 'day')} ${pick(dayParts, day, 'month')}, ${pick(dayParts, day, 'weekday')}`;
}

/**
 * Диапазон дней: «05–06.11» для многодневного, «12.11» для однодневного.
 * Месяц не повторяется, если он один и тот же.
 */
export function formatDayRange(from: Date, to: Date): string {
  const fromDay = part(from, 'day');
  const fromMonth = part(from, 'month');
  const toDay = part(to, 'day');
  const toMonth = part(to, 'month');

  if (fromDay === toDay && fromMonth === toMonth) {
    return `${fromDay}.${fromMonth}`;
  }
  if (fromMonth === toMonth) {
    return `${fromDay}–${toDay}.${toMonth}`;
  }
  return `${fromDay}.${fromMonth}–${toDay}.${toMonth}`;
}

/**
 * «2 дня 20 ч», «3 ч 15 мин», «40 мин» — насколько опоздали.
 *
 * Дни и часы без минут: когда машину не сдавали двое суток, минуты в этой
 * фразе ничего не добавляют. До часа, наоборот, важны именно минуты.
 */
export function formatLateness(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} мин`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    const rest = minutes % 60;
    return rest === 0 ? `${hours} ч` : `${hours} ч ${rest} мин`;
  }

  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  const dayWord = days % 10 === 1 && days % 100 !== 11 ? 'день' : 'дня';
  const daysPart = days >= 5 && days <= 20 ? `${days} дней` : `${days} ${dayWord}`;

  return restHours === 0 ? daysPart : `${daysPart} ${restHours} ч`;
}
