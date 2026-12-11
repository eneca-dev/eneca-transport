import 'server-only';

import { getDb } from '@/config/supabase';

/**
 * Кто едет в поездку: участники и автор, если он едет сам.
 *
 * Рецепция и АХО бронируют машины для других (решение 10.12), и тогда автор
 * в поездке не участвует: карточки «документы готовы» и «завтра выезд»
 * ему не нужны, а финотделу его имя в списке едущих мешает. «Ключи выданы»
 * автору приходит всё равно: за возврат отвечает он.
 */

export interface TripPerson {
  id: string;
  entraOid: string;
  displayName: string;
}

export interface TripPeople {
  author: TripPerson | null;
  authorTravels: boolean;
  participants: TripPerson[];
}

interface TripRow {
  author_id: string;
  author_travels: boolean;
  employees: { entra_oid: string; display_name: string } | null;
}

interface ParticipantRow {
  employee_id: string;
  employees: { entra_oid: string; display_name: string } | null;
}

export async function loadTripPeople(tripId: number): Promise<TripPeople | null> {
  const db = getDb();

  const [{ data: trip, error }, { data: participants, error: participantsError }] =
    await Promise.all([
      db
        .from('trips')
        .select('author_id, author_travels, employees!trips_author_id_fkey(entra_oid, display_name)')
        .eq('id', tripId)
        .maybeSingle<TripRow>(),
      db
        .from('trip_participants')
        .select('employee_id, employees(entra_oid, display_name)')
        .eq('trip_id', tripId)
        .returns<ParticipantRow[]>(),
    ]);

  if (error || !trip) {
    console.error(`Поездка #${tripId}: не удалось прочитать автора`, error);
    return null;
  }
  if (participantsError) {
    console.error(`Поездка #${tripId}: не удалось прочитать участников`, participantsError);
  }

  return {
    author: trip.employees
      ? {
          id: trip.author_id,
          entraOid: trip.employees.entra_oid,
          displayName: trip.employees.display_name,
        }
      : null,
    authorTravels: trip.author_travels,
    participants: (participants ?? [])
      .filter((row) => row.employees !== null)
      .map((row) => ({
        id: row.employee_id,
        entraOid: row.employees!.entra_oid,
        displayName: row.employees!.display_name,
      })),
  };
}

/** Едущие без повторов: автор первым, если он едет. */
export function travelersOf(people: TripPeople): TripPerson[] {
  const all = [
    ...(people.authorTravels && people.author ? [people.author] : []),
    ...people.participants,
  ];
  return [...new Map(all.map((person) => [person.id, person])).values()];
}
