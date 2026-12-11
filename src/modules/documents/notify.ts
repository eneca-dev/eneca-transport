import 'server-only';

import { cardK3, cardK4 } from '@/lib/bots/cards';
import { sendCard } from '@/lib/bots/teamsSender';
import { getDb } from '@/config/supabase';
import { listEmployeesByRole } from '@/modules/employees/queries';
import { DOCUMENT_AFFECTING, describeChange } from '@/modules/trips/changeLog';
import { deliverOnce, skipDelivery } from '@/modules/notifications/outbox';
import { retireTripCards } from '@/modules/notifications/retire';
import { loadTripPeople, travelersOf } from '@/modules/trips/travelers';

import type { TripCardData } from '@/lib/bots/cards';

/**
 * Уведомления вокруг документов: К3 финотделу и К4 автору.
 *
 * Пока роль «финотдел» никому не выдана, К3 отправлять некому. Это не ошибка:
 * запись в журнале отправок с причиной остаётся, и как только роль появится,
 * новые заявки начнут доходить. Старые при этом не догонят — они видны в Э5.
 */

interface TripRow {
  id: number;
  starts_at: string;
  ends_at: string;
  route: string;
  contract: string;
  purpose: string;
  author_id: string;
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
  docs_revision: number;
  status: string;
  needs_documents: boolean;
  author_travels: boolean;
  cars: { plate: string; model: string } | null;
  drivers: { full_name: string } | null;
  employees: { entra_oid: string; display_name: string } | null;
}

interface ParticipantRow {
  employees: { display_name: string } | null;
}

const TRIP_SELECT =
  'id, starts_at, ends_at, route, contract, purpose, author_id, docs_ready_at, ' +
  'docs_recheck_required, docs_revision, status, needs_documents, author_travels, ' +
  'cars(plate, model), drivers(full_name), ' +
  'employees!trips_author_id_fkey(entra_oid, display_name)';

async function loadTrip(tripId: number): Promise<{ trip: TripRow; data: TripCardData } | null> {
  const db = getDb();

  const { data: trip, error } = await db
    .from('trips')
    .select(TRIP_SELECT)
    .eq('id', tripId)
    .maybeSingle<TripRow>();

  if (error || !trip) {
    console.error(`Поездка #${tripId}: не удалось собрать данные для К3/К4`, error);
    return null;
  }

  const { data: participants } = await db
    .from('trip_participants')
    .select('employees(display_name)')
    .eq('trip_id', tripId)
    .returns<ParticipantRow[]>();

  return {
    trip,
    data: {
      id: trip.id,
      startsAt: trip.starts_at,
      endsAt: trip.ends_at,
      route: trip.route,
      contract: trip.contract,
      purpose: trip.purpose,
      carLabel: trip.cars ? `${trip.cars.model} ${trip.cars.plate}` : null,
      driverLabel: trip.drivers?.full_name ?? null,
      authorName: trip.employees?.display_name ?? '—',
      participantNames: (participants ?? []).map((row) => row.employees?.display_name ?? '—'),
      needsDocuments: trip.needs_documents,
      authorTravels: trip.author_travels,
    },
  };
}

/**
 * К3: сообщить финотделу о заявке.
 *
 * В чате остаются действия только для актуальной версии документов.
 */
export async function notifyFinanceNewRequest(
  tripId: number,
  kind: 'new' | 'recheck' = 'new',
): Promise<void> {
  const loaded = await loadTrip(tripId);

  if (!loaded) {
    return;
  }

  const { docs_revision: docsRevision, docs_ready_at, docs_recheck_required, status } = loaded.trip;

  // Поездка по Минску идёт без документов. Если её перевели из области,
  // карточки финотдела с кнопкой «Документы готовы» заменяются итогом.
  if (!loaded.trip.needs_documents) {
    await retireTripCards(tripId, ['K3'], {
      title: 'Документы не нужны',
      note: 'Поездку перевели на «по Минску»: она идёт без документов финотдела.',
    });
    return;
  }

  if (!['booked', 'docs_ready'].includes(status) || (docs_ready_at && !docs_recheck_required)) return;

  const outdated = {
    title: 'Заявка изменилась',
    note: 'Откройте актуальную заявку, чтобы проверить документы.',
    outdatedDocs: true,
  };
  if (kind === 'recheck') {
    await retireTripCards(tripId, ['K3'], { ...outdated, throughDocsRevision: docsRevision - 1 });
  }

  const recipients = await listEmployeesByRole('finance');
  // Изменение до отметки «готовы» — не «новая заявка»: финотдел её уже видел.
  const state = docs_recheck_required ? 'recheck' : kind === 'recheck' ? 'changed' : 'new';
  const changes = state === 'new' ? [] : await loadChanges(tripId);
  const card = cardK3(loaded.data, docsRevision, state, changes);

  if (recipients.length === 0) {
    await skipDelivery(
      {
        template: 'K3',
        channel: 'teams',
        tripId,
        // Получателя нет, но запись нужна: иначе непонятно, почему финотдел
        // ничего не получил. Пишем на автора — он точно существует.
        recipient: { employeeId: loaded.trip.author_id },
        dedupeKey: `K3:trip:${tripId}:revision:${docsRevision}:no-recipient`,
      },
      'Роль «финотдел» никому не выдана — отправлять некому',
    );
    return;
  }

  await Promise.all(
    recipients.map((person) =>
      deliverOnce(
        {
          template: 'K3',
          channel: 'teams',
          tripId,
          recipient: { employeeId: person.id },
          payload: { docsRevision },
          dedupeKey: `K3:trip:${tripId}:revision:${docsRevision}:employee:${person.id}`,
        },
        () => sendCard(person.id, person.entraOid, card),
      ),
    ),
  );

  // Если заявка изменилась во время отправки, новая рассылка могла ещё не
  // увидеть записанный идентификатор старой карточки.
  const { data: latest } = await getDb().from('trips')
    .select('docs_revision, status, docs_ready_at, docs_recheck_required').eq('id', tripId)
    .maybeSingle<Pick<TripRow, 'docs_revision' | 'status' | 'docs_ready_at' | 'docs_recheck_required'>>();
  if (latest && (latest.docs_revision !== docsRevision || !['booked', 'docs_ready'].includes(latest.status) ||
      (latest.docs_ready_at && !latest.docs_recheck_required))) {
    await retireTripCards(tripId, ['K3'], { ...outdated, throughDocsRevision: docsRevision });
  }
}

interface EventRow {
  kind: string;
  payload: Record<string, unknown>;
  created_at: string;
}

/**
 * Что изменилось после последней отметки «Документы готовы».
 *
 * Тот же перечень, что в Э5, и собирается он тем же описателем: иначе карточка
 * и экран рассказывали бы об одном событии по-разному.
 */
async function loadChanges(tripId: number): Promise<string[]> {
  const db = getDb();

  const { data: trip } = await db
    .from('trips')
    .select('docs_ready_at')
    .eq('id', tripId)
    .maybeSingle<{ docs_ready_at: string | null }>();

  const { data, error } = await db
    .from('trip_events')
    .select('kind, payload, created_at')
    .eq('trip_id', tripId)
    .order('created_at')
    .returns<EventRow[]>();

  if (error) {
    console.error(`Поездка #${tripId}: не удалось прочитать изменения`, error);
    return [];
  }

  const since = trip?.docs_ready_at ?? null;

  return (data ?? [])
    .filter((event) => since === null || event.created_at > since)
    .filter((event) =>
      DOCUMENT_AFFECTING.includes(event.kind as (typeof DOCUMENT_AFFECTING)[number]),
    )
    .map((event) => describeChange(event))
    .filter((line): line is string => line !== null);
}

/** К4: сообщить едущим, что документы готовы (решение 10.12). */
export async function notifyDocsReady(tripId: number, docsRevision: number): Promise<void> {
  const [loaded, people] = await Promise.all([loadTrip(tripId), loadTripPeople(tripId)]);

  if (!loaded || !people || loaded.trip.docs_revision !== docsRevision || loaded.trip.docs_recheck_required) {
    return;
  }

  const card = cardK4(loaded.data);
  const readyAt = loaded.trip.docs_ready_at ?? 'unknown';

  await Promise.all(
    travelersOf(people).map((person) =>
      deliverOnce(
        {
          template: 'K4',
          channel: 'teams',
          tripId,
          recipient: { employeeId: person.id },
          // В ключ входит момент готовности: повторная подготовка после изменения
          // заявки сообщит снова, а двойное нажатие на ту же кнопку — нет.
          dedupeKey: `K4:trip:${tripId}:${readyAt}:employee:${person.id}`,
        },
        () => sendCard(person.id, person.entraOid, card),
      ),
    ),
  );
}
