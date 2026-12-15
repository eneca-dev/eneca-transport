import { formatDay } from '@/lib/datetime';
import { minskDayBounds, toMinskDate } from '@/modules/trips/booking';

/**
 * Арифметика полос календаря: дни периода, обрезка по краям, дорожки.
 *
 * Обращений к базе здесь нет намеренно — как в `booking.ts` и
 * `drivers/calendarGrid`. Ошибка на один день не падает: полоса просто
 * встанет не над тем числом или окажется короче, чем занятость. Увидеть это
 * глазами в тридцати одной колонке невозможно, поэтому проверяться должно
 * без приложения.
 *
 * Даты сравниваются как строки «ГГГГ-ММ-ДД»: в этом виде лексикографический
 * порядок совпадает с календарным, и разбирать их в `Date` не нужно.
 */

/**
 * Что показывает полоса: этап поездки, ремонт или отсутствие водителя.
 * Порядок ключей в подписях экрана — порядок легенды.
 */
export type SpanKind = 'docs' | 'keys' | 'trip' | 'done' | 'repair' | 'away';

interface TripStage {
  status: string;
  needs_documents: boolean;
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
}

/**
 * Чего ждёт поездка — это и есть цвет полосы.
 *
 * `needs_documents` проверяется раньше отметок о документах: у поездки по
 * Минску `docs_recheck_required` тоже бывает поднят, но финотдел её не ждёт.
 */
export function tripKind(trip: TripStage): SpanKind {
  if (trip.status === 'closed') return 'done';
  if (trip.status === 'in_trip') return 'trip';
  if (trip.needs_documents && (trip.docs_ready_at === null || trip.docs_recheck_required)) {
    return 'docs';
  }
  return 'keys';
}

/**
 * Последний день, который поездка занимает в календаре.
 *
 * У закрытой это день фактического возврата: машину вернули раньше срока — она
 * уже свободна, и серая полоса до планового дня показывала бы обратное. Раньше
 * первого дня полоса не кончается: ключи могли вернуть ещё до начала брони.
 */
export function lastTripDay(firstDay: string, plannedDay: string, returnedDay: string | null): string {
  if (returnedDay === null) return plannedDay;
  return returnedDay < firstDay ? firstDay : returnedDay;
}

/** Все минские даты от начала до конца включительно. */
export function datesBetween(since: string, until: string): string[] {
  const dates: string[] = [];
  let cursor = minskDayBounds(new Date(`${since}T12:00:00+03:00`)).from;
  const last = minskDayBounds(new Date(`${until}T12:00:00+03:00`)).from;

  // Защита от бесконечного цикла при перевёрнутом периоде.
  while (cursor <= last && dates.length < 120) {
    dates.push(toMinskDate(cursor));
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
  }

  return dates;
}

export interface Bounds {
  from: string;
  to: string;
  openStart: boolean;
  openEnd: boolean;
}

/**
 * Обрезать занятость по показанному периоду.
 *
 * `null` значит, что в период она не попала вовсе. Флаги `openStart` и
 * `openEnd` говорят календарю нарисовать полосу срезанной: без них
 * трёхнедельный ремонт выглядит как недельный, и кажется, что машина
 * освободится в субботу.
 *
 * `last === null` — ремонт без срока окончания.
 */
export function clip(first: string, last: string | null, dates: string[]): Bounds | null {
  if (dates.length === 0) {
    return null;
  }

  const periodStart = dates[0];
  const periodEnd = dates[dates.length - 1];

  if (first > periodEnd || (last !== null && last < periodStart)) {
    return null;
  }

  return {
    from: first < periodStart ? periodStart : first,
    to: last === null || last > periodEnd ? periodEnd : last,
    openStart: first < periodStart,
    openEnd: last === null || last > periodEnd,
  };
}

/** «02.12 – 09.12», «02.12» для одного дня, «с 02.12, без срока» для ремонта. */
export function dateRange(since: string, until: string | null): string {
  const from = formatDay(new Date(`${since}T12:00:00+03:00`));

  if (until === null) {
    return `с ${from}, без срока`;
  }

  const to = formatDay(new Date(`${until}T12:00:00+03:00`));
  return from === to ? from : `${from} – ${to}`;
}

/** Заглавная первая буква: «отпуск» → «Отпуск». */
export function capitalize(value: string): string {
  return value.length === 0 ? value : `${value[0].toUpperCase()}${value.slice(1)}`;
}

/** Выходной по минскому календарю. */
export function isWeekend(date: string): boolean {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/**
 * Разложить занятость по дорожкам, чтобы пересекающееся не легло друг на друга.
 *
 * Две поездки у одной машины пересечься не могут — это запрещено базой. Но
 * ремонт и поездка пересечься могут, и именно это нужно увидеть: машина
 * занята и там, и там. Такая пара уедет на вторую дорожку, а не спрячется.
 */
export function toLanes<T extends { from: string; to: string }>(spans: T[]): T[][] {
  const sorted = [...spans].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );

  const lanes: T[][] = [];

  for (const span of sorted) {
    const lane = lanes.find((items) => items[items.length - 1].to < span.from);

    if (lane) {
      lane.push(span);
    } else {
      lanes.push([span]);
    }
  }

  return lanes;
}
