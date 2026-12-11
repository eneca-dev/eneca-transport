import 'server-only';

import { BOOKING_BUFFER_MINUTES } from '@/config/app';
import { getDb } from '@/config/supabase';
import { formatMoment } from '@/lib/datetime';
import { minskDayBounds, toMinskDate } from '@/modules/trips/booking';
import { loadReturnAuthors } from '@/modules/trips/returnAuthor';

import type { ReturnAuthor } from '@/modules/trips/returnAuthor';

/**
 * Экран рецепции (Э4): что выдать и что принять.
 *
 * Четыре списка, как в требованиях: просроченные, досрочный возврат, выдача,
 * возврат. Сутки — минские, а не по UTC.
 *
 * Два режима. Сегодня — рабочий: просроченные показываются все, включая
 * прошлые дни (ключи, не сданные позавчера, не должны исчезнуть с экрана), и
 * только здесь работают кнопки. Другой день — план: что выезжает и что
 * возвращается, без кнопок. Выдавать и принимать ключи можно только сейчас:
 * машина стоит у рецепции в настоящем времени, а не во вторник.
 */

export interface ReceptionTrip {
  id: number;
  status: string;
  carId: string | null;
  startsAt: string;
  endsAt: string;
  route: string;
  authorName: string;
  carLabel: string | null;
  driverName: string | null;
  /** Телефон водителя: рецепции звонить, когда машина не вернулась. */
  driverPhone: string | null;
  needsDriver: boolean;
  /** Поездка в область: ключи выдаются вместе с документами финотдела. */
  needsDocuments: boolean;
  /**
   * Можно выдавать по документам: они готовы и не требуют повторной проверки,
   * или не нужны вовсе — поездка по Минску.
   */
  docsReady: boolean;
  docsRecheckRequired: boolean;
  keysIssuedAt: string | null;
  odometerStartKm: number | null;
  odometerEndKm: number | null;
  /**
   * Машину только что приняли, и десять минут на осмотр ещё идут: время,
   * с которого её можно выдавать. `null` — выдавать можно сейчас.
   *
   * Считается здесь, а не при нажатии: отказ после нажатия «Выдать» человек
   * принимает за поломку, а не за правило.
   */
  issueFreeFrom: string | null;
  keysReturnedAt: string | null;
  /** Кто внёс данные возврата и когда: «Виктория Мороз, 10.12 14:05». */
  returnEnteredBy: string | null;
  /**
   * У этой машины сегодня есть более ранняя невыданная заявка. Перед выдачей
   * рецепция видит предупреждение: ключи могли взять не по той заявке.
   */
  earlierTrip: { id: number; startsAt: string; endsAt: string } | null;
}

export interface ReceptionDay {
  /** Показанный день, «2026-11-24» по минскому календарю. */
  day: string;
  /** Показано сегодня: только тогда есть просроченные и досрочные и работают кнопки. */
  isToday: boolean;
  /** Выдачи: заявки, которым пора ехать, а ключи ещё не выданы. */
  issues: ReceptionTrip[];
  /** Возвраты, плановое время которых приходится на показанный день. */
  returns: ReceptionTrip[];
  /**
   * Машину привезли раньше планового дня и показание одометра передали.
   * Ключи можно принять сейчас — ждать планового времени не требуется.
   */
  early: ReceptionTrip[];
  /** Поездки, у которых плановое время возврата прошло, а ключи не сданы. */
  overdue: ReceptionTrip[];
  /**
   * Выезд был раньше сегодняшнего дня, а ключи так и не выдали.
   *
   * Это не работа рецепции, а мусор: за ключами не пришли. Без отдельного
   * списка такие заявки оставались в «Выдаче» навсегда и раздували счётчик.
   */
  stale: ReceptionTrip[];
  /**
   * Остальные поездки в пути: плановый возврат позже сегодняшнего дня, данных
   * возврата ещё нет. Отсюда отменяют ошибочную выдачу и принимают досрочный
   * возврат поездки с водителем.
   */
  later: ReceptionTrip[];
  /** Ключи приняты сегодня: отсюда ошибочный приём можно отменить. */
  acceptedToday: ReceptionTrip[];
}

interface Row {
  id: number;
  status: string;
  starts_at: string;
  ends_at: string;
  route: string;
  needs_driver: boolean;
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
  needs_documents: boolean;
  keys_issued_at: string | null;
  keys_returned_at: string | null;
  odometer_start_km: number | null;
  odometer_end_km: number | null;
  car_id: string | null;
  driver_id: string | null;
  cars: { plate: string; model: string } | null;
  drivers: { full_name: string; phone: string | null } | null;
  employees: { display_name: string } | null;
}

const SELECT =
  'id, status, starts_at, ends_at, route, needs_driver, docs_ready_at, docs_recheck_required, needs_documents, ' +
  'keys_issued_at, keys_returned_at, odometer_start_km, odometer_end_km, car_id, driver_id, ' +
  'cars(plate, model), drivers(full_name, phone), employees!trips_author_id_fkey(display_name)';

/** Заявки, которых на экране нет вовсе: черновик никто не заводил, отмена не едет. */
const VISIBLE_STATUSES = ['booked', 'docs_ready', 'in_trip', 'closed'];

const NO_WAIT: ReadonlyMap<string, string> = new Map();

interface Extras {
  freeFrom?: ReadonlyMap<string, string>;
  enteredBy?: ReadonlyMap<number, ReturnAuthor>;
  earlier?: ReadonlyMap<number, ReceptionTrip['earlierTrip']>;
}

function toTrip(row: Row, { freeFrom = NO_WAIT, enteredBy, earlier }: Extras = {}): ReceptionTrip {
  const entered = enteredBy?.get(row.id);

  return {
    id: row.id,
    status: row.status,
    carId: row.car_id,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    route: row.route,
    authorName: row.employees?.display_name ?? '—',
    carLabel: row.cars ? `${row.cars.model} ${row.cars.plate}` : null,
    driverName: row.drivers?.full_name ?? null,
    driverPhone: row.drivers?.phone ?? null,
    needsDriver: row.needs_driver,
    needsDocuments: row.needs_documents,
    docsReady: !row.needs_documents || (row.docs_ready_at !== null && !row.docs_recheck_required),
    docsRecheckRequired: row.needs_documents && row.docs_recheck_required,
    keysIssuedAt: row.keys_issued_at,
    odometerStartKm: row.odometer_start_km,
    odometerEndKm: row.odometer_end_km,
    issueFreeFrom: row.car_id ? (freeFrom.get(row.car_id) ?? null) : null,
    keysReturnedAt: row.keys_returned_at,
    returnEnteredBy: entered ? `${entered.name}, ${formatMoment(new Date(entered.at))}` : null,
    earlierTrip: earlier?.get(row.id) ?? null,
  };
}

/**
 * Более ранняя невыданная заявка той же машины.
 *
 * Ищется среди того, что рецепция видит сегодня к выдаче, и среди
 * невыехавших: именно эти ключи берут по ошибке, когда машина одна, а
 * заявок на неё несколько.
 */
function earlierUnissued(issues: Row[], stale: Row[]): Map<number, ReceptionTrip['earlierTrip']> {
  const result = new Map<number, ReceptionTrip['earlierTrip']>();
  const waiting = [...stale, ...issues];

  for (const trip of issues) {
    const before = waiting
      .filter(
        (other) =>
          other.id !== trip.id &&
          other.car_id !== null &&
          other.car_id === trip.car_id &&
          other.starts_at < trip.starts_at,
      )
      .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];

    if (before) {
      result.set(trip.id, { id: before.id, startsAt: before.starts_at, endsAt: before.ends_at });
    }
  }

  return result;
}

/**
 * По каким машинам десять минут на приём и осмотр ещё идут.
 *
 * Ключ — машина, значение — время, с которого её можно выдать. Берутся только
 * возвраты за последние десять минут: всё, что раньше, уже свободно.
 */
async function recentReturns(carIds: (string | null)[], now: Date): Promise<Map<string, string>> {
  const free = new Map<string, string>();
  const ids = [...new Set(carIds.filter((id): id is string => id !== null))];

  if (ids.length === 0) {
    return free;
  }

  const since = new Date(now.getTime() - BOOKING_BUFFER_MINUTES * 60_000).toISOString();

  const { data, error } = await getDb()
    .from('trips')
    .select('car_id, keys_returned_at')
    .in('car_id', ids)
    .eq('status', 'closed')
    .gte('keys_returned_at', since)
    .order('keys_returned_at', { ascending: false })
    .returns<{ car_id: string; keys_returned_at: string }[]>();

  if (error) {
    // Из-за сбоя проверки выдачу не запрещаем: при нажатии то же правило
    // повторит `issueTooSoon`, и причина будет названа там.
    console.error('Не удалось проверить недавние возвраты', error);
    return free;
  }

  for (const row of data ?? []) {
    if (!free.has(row.car_id)) {
      free.set(
        row.car_id,
        new Date(
          new Date(row.keys_returned_at).getTime() + BOOKING_BUFFER_MINUTES * 60_000,
        ).toISOString(),
      );
    }
  }

  return free;
}

/** Границы показанного дня. Полдень, чтобы разбор даты не уехал через сутки. */
function dayBounds(day: string): { from: Date; to: Date } {
  return minskDayBounds(new Date(`${day}T12:00:00+03:00`));
}

/** План на другой день: кто выезжает и кто возвращается, без кнопок. */
async function listPlannedDay(day: string): Promise<ReceptionDay> {
  const db = getDb();
  const { from, to } = dayBounds(day);

  const [issues, returns] = await Promise.all([
    db
      .from('trips')
      .select(SELECT)
      .in('status', VISIBLE_STATUSES)
      .gte('starts_at', from.toISOString())
      .lt('starts_at', to.toISOString())
      .order('starts_at')
      .returns<Row[]>(),
    db
      .from('trips')
      .select(SELECT)
      .in('status', VISIBLE_STATUSES)
      .gte('ends_at', from.toISOString())
      .lt('ends_at', to.toISOString())
      .order('ends_at')
      .returns<Row[]>(),
  ]);

  if (issues.error) {
    throw new Error(`Не удалось прочитать выдачи: ${issues.error.message}`);
  }
  if (returns.error) {
    throw new Error(`Не удалось прочитать возвраты: ${returns.error.message}`);
  }

  return {
    day,
    isToday: false,
    issues: (issues.data ?? []).map((row) => toTrip(row)),
    returns: (returns.data ?? []).map((row) => toTrip(row)),
    early: [],
    overdue: [],
    stale: [],
    later: [],
    acceptedToday: [],
  };
}

/**
 * Что на экране рецепции.
 *
 * `day` не задан — сегодня. Заданный день, совпавший с сегодняшним, тоже даёт
 * рабочий режим: иначе кнопки исчезали бы от нажатия на «Сегодня».
 */
export async function listReceptionDay(day?: string, now = new Date()): Promise<ReceptionDay> {
  const today = toMinskDate(now);

  if (day && day !== today) {
    return listPlannedDay(day);
  }

  const db = getDb();
  const { from, to } = minskDayBounds(now);
  const nowIso = now.toISOString();
  const startOfDay = from.toISOString();
  const endOfDay = to.toISOString();

  // Выдачи: сегодняшние выезды, по которым ключи не выданы. Прошедшие часы
  // сегодняшнего дня остаются — за ключами могли опоздать на час.
  const issues = await db
    .from('trips')
    .select(SELECT)
    .in('status', ['booked', 'docs_ready'])
    .gte('starts_at', startOfDay)
    .lt('starts_at', endOfDay)
    .order('starts_at')
    .returns<Row[]>();

  if (issues.error) {
    throw new Error(`Не удалось прочитать выдачи: ${issues.error.message}`);
  }

  // За ключами не пришли вовсе: выезд был раньше сегодняшнего дня. Держать их
  // в «Выдаче» нельзя — они там копятся и выглядят как работа на сегодня.
  const stale = await db
    .from('trips')
    .select(SELECT)
    .in('status', ['booked', 'docs_ready'])
    .lt('starts_at', startOfDay)
    .order('starts_at')
    .returns<Row[]>();

  if (stale.error) {
    throw new Error(`Не удалось прочитать невыехавшие: ${stale.error.message}`);
  }

  const inTrip = await db
    .from('trips')
    .select(SELECT)
    .eq('status', 'in_trip')
    .order('ends_at')
    .returns<Row[]>();

  if (inTrip.error) {
    throw new Error(`Не удалось прочитать поездки в пути: ${inTrip.error.message}`);
  }

  // Принятые сегодня: отсюда отменяют ошибочный приём.
  const accepted = await db
    .from('trips')
    .select(SELECT)
    .eq('status', 'closed')
    .gte('keys_returned_at', startOfDay)
    .lt('keys_returned_at', endOfDay)
    .order('keys_returned_at', { ascending: false })
    .returns<Row[]>();

  if (accepted.error) {
    throw new Error(`Не удалось прочитать принятые сегодня: ${accepted.error.message}`);
  }

  const enteredBy = await loadReturnAuthors(
    [...(inTrip.data ?? []), ...(accepted.data ?? [])]
      .filter((row) => row.odometer_end_km !== null)
      .map((row) => row.id),
  );

  const returns: ReceptionTrip[] = [];
  const early: ReceptionTrip[] = [];
  const overdue: ReceptionTrip[] = [];
  const later: ReceptionTrip[] = [];

  for (const row of inTrip.data ?? []) {
    const trip = toTrip(row, { enteredBy });

    // Просрочка важнее принадлежности к сегодняшнему дню: поездка, которую
    // должны были вернуть утром, нужна рецепции в списке просроченных.
    if (row.ends_at < nowIso) {
      overdue.push(trip);
    } else if (row.ends_at < endOfDay) {
      returns.push(trip);
    } else if (row.odometer_end_km !== null) {
      // Плановый возврат ещё не наступил, а машину уже привезли и показание
      // передали. Без этого списка такую поездку рецепция не видит вовсе и не
      // может принять ключи до планового дня — а требования говорят обратное:
      // «ждать планового времени не требуется».
      early.push(trip);
    } else {
      // Остальные поездки в пути. Без этого списка их не видно нигде: ни
      // ошибочную выдачу не отменить, ни досрочный возврат с водителем не
      // принять — показание за водителя теперь вносит сама рецепция.
      later.push(trip);
    }
  }

  const freeFrom = await recentReturns(
    (issues.data ?? []).map((row) => row.car_id),
    now,
  );

  const earlier = earlierUnissued(issues.data ?? [], stale.data ?? []);

  return {
    day: today,
    isToday: true,
    issues: (issues.data ?? []).map((row) => toTrip(row, { freeFrom, earlier })),
    returns,
    early,
    overdue,
    stale: (stale.data ?? []).map((row) => toTrip(row)),
    later,
    acceptedToday: (accepted.data ?? []).map((row) => toTrip(row, { enteredBy })),
  };
}
