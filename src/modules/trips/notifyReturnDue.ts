import 'server-only';

import { cardK18, cardK8 } from '@/lib/bots/cards';
import { sendCard } from '@/lib/bots/teamsSender';
import { formatMoment } from '@/lib/datetime';
import { getDb } from '@/config/supabase';
import { listEmployeesByRole } from '@/modules/employees/queries';
import { deliverOnce } from '@/modules/notifications/outbox';

import type { TripCardData } from '@/lib/bots/cards';

/**
 * К8: автору поездки без водителя — пора оформить возврат.
 *
 * Отправляется планировщиком в плановое время возврата. Данные поездки с
 * водителем вносит рецепция (К18), поэтому автору К8 не уходит: иначе
 * одометр вводили бы двое.
 *
 * `repeat` — тот же запрос через два часа, если ключи так и не сданы. У него
 * свой ключ защиты от повтора и свой заголовок: «ключи ещё не сданы» вместо
 * «время возврата», иначе человек решит, что пришло то же самое сообщение.
 */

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
  employees: { entra_oid: string; display_name: string } | null;
}

const SELECT =
  'id, starts_at, ends_at, route, contract, purpose, author_id, odometer_start_km, ' +
  'cars(plate, model), employees!trips_author_id_fkey(entra_oid, display_name)';

export async function notifyReturnDue(tripId: number, repeat = false): Promise<void> {
  const { data: trip, error } = await getDb()
    .from('trips')
    .select(SELECT)
    .eq('id', tripId)
    .maybeSingle<TripRow>();

  if (error || !trip?.employees) {
    console.error(`Поездка #${tripId}: не удалось собрать данные для К8`, error);
    return;
  }

  const author = trip.employees;

  const data: TripCardData = {
    id: trip.id,
    startsAt: trip.starts_at,
    endsAt: trip.ends_at,
    route: trip.route,
    contract: trip.contract,
    purpose: trip.purpose,
    carLabel: trip.cars ? `${trip.cars.model} ${trip.cars.plate}` : null,
    driverLabel: null,
    authorName: author.display_name,
    participantNames: [],
  };

  await deliverOnce(
    {
      template: 'K8',
      channel: 'teams',
      tripId,
      recipient: { employeeId: trip.author_id },
      dedupeKey: repeat ? `K8:repeat:trip:${tripId}` : `K8:trip:${tripId}`,
    },
    () =>
      sendCard(
        trip.author_id,
        author.entra_oid,
        cardK8(data, trip.odometer_start_km ?? 0, repeat),
      ),
  );
}

interface DriverTripRow {
  id: number;
  starts_at: string;
  ends_at: string;
  route: string;
  contract: string;
  purpose: string;
  cars: { plate: string; model: string } | null;
  drivers: { full_name: string; phone: string | null } | null;
  employees: { display_name: string } | null;
}

const DRIVER_TRIP_SELECT =
  'id, starts_at, ends_at, route, contract, purpose, cars(plate, model), ' +
  'drivers(full_name, phone), employees!trips_author_id_fkey(display_name)';

/**
 * К18: всей рецепции — поездка с водителем должна вернуться.
 *
 * Без Telegram данные возврата за водителя вносит рецепция, поэтому просьба
 * идёт ей, а не автору: автор с водителем мог и не ездить. Ключ свой у каждого
 * получателя — карточку получают все, а после ввода данных её у всех заменяет
 * итог (`retireTripCards(…, ['K18'])` в приёме ключей).
 */
export async function notifyReceptionReturnDue(tripId: number, repeat = false): Promise<void> {
  const { data: trip, error } = await getDb()
    .from('trips')
    .select(DRIVER_TRIP_SELECT)
    .eq('id', tripId)
    .maybeSingle<DriverTripRow>();

  if (error || !trip) {
    console.error(`Поездка #${tripId}: не удалось собрать данные для К18`, error);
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
    participantNames: [],
  };

  const card = cardK18(data, formatMoment(new Date(trip.ends_at)), trip.drivers?.phone ?? null, repeat);
  const reception = await listEmployeesByRole('reception');

  for (const person of reception) {
    await deliverOnce(
      {
        template: 'K18',
        channel: 'teams',
        tripId,
        recipient: { employeeId: person.id },
        dedupeKey: `K18:${repeat ? 'repeat:' : ''}trip:${tripId}:employee:${person.id}`,
      },
      () => sendCard(person.id, person.entraOid, card),
    );
  }
}
