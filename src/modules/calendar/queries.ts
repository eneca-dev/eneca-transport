import 'server-only';

import { getDb } from '@/config/supabase';
import { formatMoment, formatPeriod } from '@/lib/datetime';
import { REASON_LABEL } from '@/modules/drivers/queries';
import { minskDayBounds, toMinskDate } from '@/modules/trips/booking';

import { capitalize, clip, dateRange, datesBetween, lastTripDay, tripKind } from './spans';

import type { UnavailabilityReason } from '@/modules/drivers/queries';
import type { SpanKind } from './spans';

/**
 * Календарь занятости (Э6): машины и водители по дням.
 *
 * Отдаются не ячейки по дням, а **отрезки**: «с 25 по 26 ноября занята
 * поездкой #127». Так календарь рисует многодневную занятость одной полосой,
 * а не повторяет одну и ту же подпись в каждой клетке.
 *
 * Цвет говорит, чего ждёт поездка, номер на полосе — какая это заявка,
 * остальное показывается подсказкой.
 *
 * Занятость считается по минским суткам: поездка с 23:00 до 01:00 занимает два
 * дня, и в календаре должна быть видна в оба.
 */

export interface CalendarSpan {
  key: string;
  kind: SpanKind;
  /** Номер поездки — только у занятости поездкой, по нему открывается Э3. */
  tripId: number | null;
  /** Ремонт — только у полосы ремонта, по нему открывается окно ремонта. */
  repair: CalendarRepair | null;
  /** Первый и последний день отрезка в пределах показанного периода. */
  from: string;
  to: string;
  /** Отрезок начался раньше периода или кончится позже — рисуем срезанным. */
  openStart: boolean;
  openEnd: boolean;
  /** Первая строка подсказки: «#127 · Минск → Гомель → Минск». */
  title: string;
  /** Вторая: «25.11 07:00 – 26.11 19:00» или «02.12 – 09.12». */
  when: string;
  /** Третья: машина и водитель, примечание ремонта, причина отсутствия. */
  detail: string | null;
  /** Кто забронировал — у поездки; с ним договариваются о машине. */
  author: string | null;
}

/** Ремонт целиком, а не срезанный по видимому периоду: для окна ремонта. */
export interface CalendarRepair {
  id: string;
  carId: string;
  since: string;
  until: string | null;
  note: string | null;
}

export interface CalendarRow {
  id: string;
  title: string;
  subtitle: string | null;
  /** Одометр машины — для окна ремонта; у водителя `null`. */
  odometerKm: number | null;
  spans: CalendarSpan[];
}

export interface CalendarData {
  /** Подряд идущие минские даты периода. */
  dates: string[];
  cars: CalendarRow[];
  drivers: CalendarRow[];
}

/**
 * Кто смотрит. Остальные сотрудники видят занятость, маршрут и автора, но не
 * рабочие подробности: примечания к ремонту и причину отсутствия водителя.
 */
export interface CalendarViewer {
  /** АХО и рецепция: подробности и переход в карточку поездки. */
  staff: boolean;
  /** Только АХО: переход к ремонту на вкладку «Машины». */
  aho: boolean;
}

interface TripRow {
  id: number;
  starts_at: string;
  ends_at: string;
  status: string;
  needs_documents: boolean;
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
  keys_returned_at: string | null;
  route: string;
  car_id: string | null;
  driver_id: string | null;
  cars: { model: string; plate: string } | null;
  drivers: { full_name: string } | null;
  employees: { display_name: string } | null;
}

interface RepairRow {
  id: string;
  car_id: string;
  since: string;
  until: string | null;
  note: string | null;
}

interface AwayRow {
  driver_id: string;
  since: string;
  until: string;
  reason: UnavailabilityReason;
  note: string | null;
}

const TRIP_SELECT =
  'id, starts_at, ends_at, status, needs_documents, docs_ready_at, docs_recheck_required, ' +
  'keys_returned_at, route, car_id, driver_id, cars(model, plate), drivers(full_name), ' +
  'employees!trips_author_id_fkey(display_name)';

export async function loadCalendar(
  since: string,
  until: string,
  viewer: CalendarViewer,
): Promise<CalendarData> {
  const db = getDb();
  const dates = datesBetween(since, until);

  if (dates.length === 0) {
    return { dates: [], cars: [], drivers: [] };
  }

  const from = minskDayBounds(new Date(`${since}T12:00:00+03:00`)).from;
  const to = minskDayBounds(new Date(`${until}T12:00:00+03:00`)).to;

  // Запросы друг от друга не зависят — параллельно, а не по очереди: каждый
  // лишний круг до базы человек ждёт при каждом листании недели.
  const [cars, drivers, trips, repairs, away] = await Promise.all([
    db
      .from('cars')
      .select('id, plate, model, odometer_km')
      .eq('is_active', true)
      .order('plate')
      .returns<{ id: string; plate: string; model: string; odometer_km: number | null }[]>(),
    db
      .from('drivers')
      .select('id, full_name')
      .eq('is_active', true)
      .order('full_name')
      .returns<{ id: string; full_name: string }[]>(),
    // Закрытые тоже показываем, серым: иначе поездка пропадает из календаря в
    // момент приёма ключей, и её ищут. Отменённых и черновиков нет.
    // Второе условие — для вернувшихся позже срока: по плану такая поездка
    // кончилась до начала периода, а машина стояла занятой уже в нём.
    db
      .from('trips')
      .select(TRIP_SELECT)
      .in('status', ['booked', 'docs_ready', 'in_trip', 'closed'])
      .lt('starts_at', to.toISOString())
      .or(`ends_at.gte."${from.toISOString()}",keys_returned_at.gte."${from.toISOString()}"`)
      .order('starts_at')
      .returns<TripRow[]>(),
    db
      .from('car_repairs')
      .select('id, car_id, since, until, note')
      .or(`until.is.null,until.gte.${since}`)
      .lte('since', until)
      .order('since')
      .returns<RepairRow[]>(),
    db
      .from('driver_unavailability')
      .select('driver_id, since, until, reason, note')
      .lte('since', until)
      .gte('until', since)
      .order('since')
      .returns<AwayRow[]>(),
  ]);

  if (cars.error || drivers.error) {
    throw new Error(`Не удалось прочитать справочники: ${(cars.error ?? drivers.error)!.message}`);
  }

  if (trips.error || repairs.error || away.error) {
    throw new Error(
      `Не удалось прочитать занятость: ${(trips.error ?? repairs.error ?? away.error)!.message}`,
    );
  }

  const carRows: CalendarRow[] = (cars.data ?? []).map((car) => ({
    id: car.id,
    title: car.model,
    subtitle: car.plate,
    odometerKm: car.odometer_km,
    spans: [],
  }));

  const driverRows: CalendarRow[] = (drivers.data ?? []).map((driver) => ({
    id: driver.id,
    title: driver.full_name,
    subtitle: null,
    odometerKm: null,
    spans: [],
  }));

  const byId = new Map<string, CalendarRow>(
    [...carRows, ...driverRows].map((row) => [row.id, row]),
  );

  const put = (id: string | null, span: CalendarSpan) => {
    if (!id) return;
    byId.get(id)?.spans.push(span);
  };

  for (const trip of trips.data ?? []) {
    const kind = tripKind(trip);
    const returnedAt =
      kind === 'done' && trip.keys_returned_at ? new Date(trip.keys_returned_at) : null;
    const firstDay = toMinskDate(new Date(trip.starts_at));
    const lastDay = lastTripDay(
      firstDay,
      toMinskDate(new Date(trip.ends_at)),
      returnedAt && toMinskDate(returnedAt),
    );
    const bounds = clip(firstDay, lastDay, dates);

    if (!bounds) {
      continue;
    }

    const car = trip.cars ? `${trip.cars.model} ${trip.cars.plate}` : 'машина не выбрана';
    const driver = trip.drivers ? trip.drivers.full_name : 'без водителя';

    const span: CalendarSpan = {
      key: `trip-${trip.id}`,
      kind,
      tripId: trip.id,
      repair: null,
      ...bounds,
      title: `#${trip.id} · ${trip.route}`,
      when:
        formatPeriod(new Date(trip.starts_at), new Date(trip.ends_at)) +
        (returnedAt ? `, вернули ${formatMoment(returnedAt)}` : ''),
      detail: `${car} · ${driver}`,
      author: trip.employees?.display_name ?? null,
    };

    put(trip.car_id, span);
    put(trip.driver_id, span);
  }

  for (const repair of repairs.data ?? []) {
    const bounds = clip(repair.since, repair.until, dates);

    if (!bounds) {
      continue;
    }

    put(repair.car_id, {
      key: `repair-${repair.id}`,
      kind: 'repair',
      tripId: null,
      repair: viewer.aho
        ? {
            id: repair.id,
            carId: repair.car_id,
            since: repair.since,
            until: repair.until,
            note: repair.note,
          }
        : null,
      ...bounds,
      title: 'Ремонт',
      when: dateRange(repair.since, repair.until),
      detail: viewer.staff ? repair.note : null,
      author: null,
    });
  }

  for (const period of away.data ?? []) {
    const bounds = clip(period.since, period.until, dates);

    if (!bounds) {
      continue;
    }

    put(period.driver_id, {
      key: `away-${period.driver_id}-${period.since}`,
      kind: 'away',
      tripId: null,
      repair: null,
      ...bounds,
      // Отпуск это или больничный — дело АХО; остальным достаточно знать,
      // что водителя в эти дни нет.
      title: viewer.staff ? capitalize(REASON_LABEL[period.reason]) : 'Не работает',
      when: dateRange(period.since, period.until),
      detail: viewer.staff ? period.note : null,
      author: null,
    });
  }

  return { dates, cars: carRows, drivers: driverRows };
}
