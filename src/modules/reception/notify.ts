import 'server-only';

import { cardK6, cardK7 } from '@/lib/bots/cards';
import { sendCard } from '@/lib/bots/teamsSender';
import { RECEPTION_SUMMARY_HOUR } from '@/config/app';
import { getDb } from '@/config/supabase';
import { formatDateLabel, formatMoment, formatTime } from '@/lib/datetime';
import { listEmployeesByRole } from '@/modules/employees/queries';
import { deliverOnce } from '@/modules/notifications/outbox';
import { minskHour } from '@/modules/trips/booking';
import { tripLabelFrom } from '@/modules/trips/tripLabel';
import { loadTripPeople } from '@/modules/trips/travelers';

import { listReceptionDay } from './queries';

import type { ReceptionLine, ReceptionSummary, TripCardData } from '@/lib/bots/cards';
import type { ReceptionDay, ReceptionTrip } from './queries';

/** Уведомления рецепции: К7 автору о выданных ключах, К6 — сводка на утро. */

interface TripRow {
  id: number;
  starts_at: string;
  ends_at: string;
  route: string;
  contract: string;
  purpose: string;
  author_id: string;
  odometer_start_km: number | null;
  cars: { plate: string; model: string } | null;
  drivers: { full_name: string } | null;
  employees: { entra_oid: string; display_name: string } | null;
}

const SELECT =
  'id, starts_at, ends_at, route, contract, purpose, author_id, odometer_start_km, ' +
  'cars(plate, model), drivers(full_name), ' +
  'employees!trips_author_id_fkey(entra_oid, display_name)';

/**
 * К7: ключи выданы.
 *
 * Автору — всегда и со сроком возврата: за возврат отвечает он, даже если сам
 * не поехал (решение 10.12). Участникам — без срока и одометра: возврат не их
 * забота.
 */
export async function notifyKeysIssued(tripId: number): Promise<void> {
  const [{ data: trip, error }, people] = await Promise.all([
    getDb().from('trips').select(SELECT).eq('id', tripId).maybeSingle<TripRow>(),
    loadTripPeople(tripId),
  ]);

  if (error || !trip || !people) {
    console.error(`Поездка #${tripId}: не удалось собрать данные для К7`, error);
    return;
  }

  const data: TripCardData = {
    id: trip.id,
    startsAt: trip.starts_at,
    endsAt: trip.ends_at,
    route: trip.route,
    contract: trip.contract,
    purpose: trip.purpose,
    carLabel: trip.cars ? `${trip.cars.model} ${trip.cars.plate}` : null,
    driverLabel: trip.drivers?.full_name ?? null,
    authorName: trip.employees?.display_name ?? '—',
    participantNames: people.participants.map((person) => person.displayName),
    authorTravels: people.authorTravels,
  };
  const returnBy = formatMoment(new Date(trip.ends_at));
  const odometerStart = trip.odometer_start_km ?? 0;
  const authorCard = cardK7(data, returnBy, odometerStart, true);
  const participantCard = cardK7(data, returnBy, odometerStart, false);

  const recipients = [
    ...(people.author ? [{ person: people.author, card: authorCard }] : []),
    ...people.participants
      .filter((person) => person.id !== people.author?.id)
      .map((person) => ({ person, card: participantCard })),
  ];

  await Promise.all(
    recipients.map(({ person, card }) =>
      deliverOnce(
        {
          template: 'K7',
          channel: 'teams',
          tripId,
          recipient: { employeeId: person.id },
          dedupeKey: `K7:trip:${tripId}:employee:${person.id}`,
        },
        () => sendCard(person.id, person.entraOid, card),
      ),
    ),
  );
}

/** Одна строка сводки: поездка, машина и кто отвечает. */
function line(trip: ReceptionTrip, when: string): ReceptionLine {
  const who = trip.driverName ? `${trip.authorName} / вод. ${trip.driverName}` : trip.authorName;
  const parts = [
    tripLabelFrom(trip.id, trip.startsAt, trip.endsAt),
    trip.carLabel ?? 'машина не выбрана',
    who,
  ];

  return { when, what: parts.join(' · ') };
}

function toSummary(day: ReceptionDay): ReceptionSummary {
  return {
    day: formatDateLabel(day.day),
    // У выдачи отмечаем документы: без них ключи не выдать, и узнать об этом
    // лучше утром, а не когда человек уже стоит у стойки. Пометка идёт в
    // правую колонку: длинный заголовок в FactSet сжимает значение.
    issues: day.issues.map((trip) => {
      const row = line(trip, `Выдать ${formatTime(new Date(trip.startsAt))}`);
      return trip.docsReady ? row : { ...row, what: `${row.what} · документы не готовы` };
    }),
    returns: day.returns.map((trip) => line(trip, `Принять ${formatTime(new Date(trip.endsAt))}`)),
    early: day.early.map((trip) => line(trip, 'Принять, привезли раньше')),
    overdue: day.overdue.map((trip) =>
      line(trip, `Просрочено с ${formatMoment(new Date(trip.endsAt))}`),
    ),
  };
}

/**
 * К6: утренняя сводка рецепции.
 *
 * В требованиях «каждое утро». Пустую не отправляем: сводка «сегодня ничего»
 * приучает не открывать сообщения, и к тому дню, когда работа появится, её
 * перестанут читать. Приходит каждый день, включая выходные (решение 08.12).
 *
 * Данные берутся тем же запросом, что рисует экран Э4: иначе карточка и экран
 * однажды разойдутся, и верить будет нечему.
 *
 * Список «за ключами не пришли» в сводку не входит: это не работа на сегодня,
 * а хвост прошлых дней, и на экране он стоит отдельно по той же причине.
 */
export async function notifyReceptionDay(now: Date): Promise<number> {
  if (minskHour(now) !== RECEPTION_SUMMARY_HOUR) {
    return 0;
  }

  const day = await listReceptionDay(undefined, now);
  const summary = toSummary(day);
  const total =
    summary.issues.length + summary.returns.length + summary.early.length + summary.overdue.length;

  if (total === 0) {
    return 0;
  }

  const recipients = await listEmployeesByRole('reception');

  if (recipients.length === 0) {
    return 0;
  }

  const card = cardK6(summary);

  await Promise.all(
    recipients.map((person) =>
      deliverOnce(
        {
          template: 'K6',
          channel: 'teams',
          // Сводка не про одну поездку, а про день.
          tripId: null,
          recipient: { employeeId: person.id },
          dedupeKey: `K6:day:${day.day}:employee:${person.id}`,
        },
        () => sendCard(person.id, person.entraOid, card),
      ),
    ),
  );

  return recipients.length;
}
