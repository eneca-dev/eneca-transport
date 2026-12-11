import 'server-only';

import { cardK15, cardK5 } from '@/lib/bots/cards';
import { sendCard } from '@/lib/bots/teamsSender';
import { sendTelegramMessage } from '@/lib/bots/telegram';
import { messageT3 } from '@/lib/bots/telegramMessages';
import { DRIVER_TELEGRAM_ENABLED, OVERDUE_REMINDER_HOUR, REMINDER_EVE_HOUR } from '@/config/app';
import { getDb } from '@/config/supabase';
import { formatMoment, formatWhenAhead } from '@/lib/datetime';
import { listEmployeesByRole } from '@/modules/employees/queries';
import { deliverOnce } from '@/modules/notifications/outbox';
import { notifyReceptionDay } from '@/modules/reception/notify';

import {
  isMinskWorkingTime,
  minskDayBounds,
  minskHour,
  toMinskDate,
} from './booking';
import { tripRef } from './tripLabel';
import { loadTripPeople, travelersOf } from './travelers';
import { skipDriverDelivery } from './undelivered';

import type { TripCardData } from '@/lib/bots/cards';

/**
 * Напоминания по расписанию: К5 и Т3 накануне выезда, К15 о несданных ключах.
 *
 * Все три привязаны к часу по минскому времени. Планировщик ходит раз в минуту,
 * поэтому условие «уже наступил такой-то час» выполняется весь остаток дня — от
 * повторной отправки защищает ключ с датой в нём.
 */

interface TripRow {
  id: number;
  starts_at: string;
  ends_at: string;
  route: string;
  contract: string;
  purpose: string;
  author_id: string;
  driver_id: string | null;
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
  needs_documents: boolean;
  odometer_end_km: number | null;
  cars: { plate: string; model: string } | null;
  drivers: { full_name: string; telegram_chat_id: number | null } | null;
  employees: { entra_oid: string; display_name: string } | null;
}

const SELECT =
  'id, starts_at, ends_at, route, contract, purpose, author_id, driver_id, ' +
  'docs_ready_at, docs_recheck_required, needs_documents, odometer_end_km, ' +
  'cars(plate, model), drivers(full_name, telegram_chat_id), ' +
  'employees!trips_author_id_fkey(entra_oid, display_name)';

function toCardData(trip: TripRow): TripCardData {
  return {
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
    needsDocuments: trip.needs_documents,
  };
}

/**
 * К5 автору и Т3 водителю — накануне выезда, в 17:00 каждого дня, включая
 * выходные (решение 08.12: напоминания без привязки к рабочему времени).
 *
 * Час ровно, а не «уже 17:00 или позже»: планировщик ходит круглосуточно, и у
 * заявки, заведённой в 23:00 на завтра, напоминание ушло бы в 23:00 —
 * водителю вдобавок через минуту после Т1. Заявка, заведённая после 17:00,
 * напоминания накануне не получает: карточка о создании только что пришла.
 */
async function remindDayBefore(now: Date): Promise<number> {
  if (minskHour(now) !== REMINDER_EVE_HOUR) {
    return 0;
  }

  const db = getDb();
  const { from: tomorrow, to: until } = minskDayBounds(
    new Date(now.getTime() + 24 * 60 * 60 * 1000),
  );

  const { data, error } = await db
    .from('trips')
    .select(SELECT)
    .in('status', ['booked', 'docs_ready'])
    .gte('starts_at', tomorrow.toISOString())
    .lt('starts_at', until.toISOString())
    .returns<TripRow[]>();

  if (error) {
    throw new Error(`Не удалось найти выезды на завтра: ${error.message}`);
  }

  const trips = data ?? [];

  for (const trip of trips) {
    const departure = formatMoment(new Date(trip.starts_at));
    const when = formatWhenAhead(now, new Date(trip.starts_at));

    // К5 едущим, а не автору: рецепция бронирует машины для других, и
    // напоминание «завтра выезд» нужно тем, кто поедет (решение 10.12).
    const people = await loadTripPeople(trip.id);
    if (people) {
      const card = cardK5(
        {
          ...toCardData(trip),
          participantNames: people.participants.map((person) => person.displayName),
          authorTravels: people.authorTravels,
        },
        when,
        departure,
        trip.docs_ready_at !== null && !trip.docs_recheck_required,
      );

      for (const person of travelersOf(people)) {
        await deliverOnce(
          {
            template: 'K5',
            channel: 'teams',
            tripId: trip.id,
            recipient: { employeeId: person.id },
            // У автора ключ прежний: до 10.12 К5 уходила только ему, и
            // смена ключа в день деплоя прислала бы напоминание второй раз.
            dedupeKey: person.id === trip.author_id
              ? `K5:trip:${trip.id}`
              : `K5:trip:${trip.id}:employee:${person.id}`,
          },
          () => sendCard(person.id, person.entraOid, card),
        );
      }
    }

    if (trip.driver_id) {
      const entry = {
        template: 'T3',
        channel: 'telegram' as const,
        tripId: trip.id,
        recipient: { driverId: trip.driver_id },
        dedupeKey: `T3:trip:${trip.id}`,
      };
      const chatId = trip.drivers?.telegram_chat_id ?? null;

      if (chatId === null) {
        await skipDriverDelivery(entry, {
          tripId: trip.id,
          driverId: trip.driver_id,
          driverName: trip.drivers?.full_name ?? 'водитель',
          what: 'напоминание накануне выезда',
        });
      } else {
        const carLabel = trip.cars ? `${trip.cars.model} ${trip.cars.plate}` : null;
        await deliverOnce(entry, () =>
          sendTelegramMessage(
            chatId,
            messageT3(
              tripRef(trip),
              when,
              departure,
              carLabel,
              trip.employees?.display_name ?? null,
            ),
            { withKeyboard: true },
          ),
        );
      }
    }
  }

  return trips.length;
}

/**
 * К15 автору и АХО — ключи не сданы.
 *
 * Берутся поездки, у которых плановый возврат был раньше начала сегодняшних
 * минских суток: «не сданы до утра» из требований. Напоминаем раз в день,
 * поэтому в ключе дата.
 *
 * В выходные не напоминаем вовсе. Ключи принимает рецепция, в субботу она
 * закрыта, и напоминание просит сделать невозможное. В понедельник в 9:00
 * К15 уйдёт — и автору, и АХО.
 *
 * Час напоминания совпадает с началом рабочего дня, но проверяется отдельно:
 * «утром, когда рецепция открылась» — это требование к К15, а не следствие
 * рабочего времени.
 */
async function remindOverdue(now: Date): Promise<number> {
  if (!isMinskWorkingTime(now) || minskHour(now) < OVERDUE_REMINDER_HOUR) {
    return 0;
  }

  const db = getDb();
  const { from } = minskDayBounds(now);

  const { data, error } = await db
    .from('trips')
    .select(SELECT)
    .eq('status', 'in_trip')
    .lt('ends_at', from.toISOString())
    .returns<TripRow[]>();

  if (error) {
    throw new Error(`Не удалось найти несданные ключи: ${error.message}`);
  }

  const trips = data ?? [];

  if (trips.length === 0) {
    return 0;
  }

  const day = toMinskDate(now);
  // У кого есть и роль рецепции, в тот же час получает сводку К6, а в ней
  // просроченные уже перечислены. Вторая карточка о том же ему не нужна.
  const [allAho, reception] = await Promise.all([
    listEmployeesByRole('aho'),
    listEmployeesByRole('reception'),
  ]);
  const receptionIds = new Set(reception.map((person) => person.id));
  const aho = allAho.filter((person) => !receptionIds.has(person.id));

  for (const trip of trips) {
    /**
     * Показание передано — автор сделал всё, что мог.
     *
     * Прежде К15 уходила ему каждое утро с текстом «ключи не сданы», хотя
     * сдать их он уже не может: ключи принимает рецепция. Упрекать человека за
     * чужую работу нельзя, поэтому в этом случае напоминание остаётся АХО —
     * она за этим и следит.
     */
    const odometerIn = trip.odometer_end_km !== null;
    // Возврат поездки с водителем вносит рецепция (решение 10.12): автору
    // нечего с этим сделать, и упрекать его нельзя. Остаётся АХО.
    const byReception = !DRIVER_TELEGRAM_ENABLED && trip.driver_id !== null;
    const withAuthor = trip.employees !== null && !odometerIn && !byReception;

    const card = cardK15(toCardData(trip), formatMoment(new Date(trip.ends_at)), odometerIn);

    const recipients = [
      ...(withAuthor && trip.employees
        ? [{ id: trip.author_id, entraOid: trip.employees.entra_oid }]
        : []),
      ...aho
        .filter((person) => !withAuthor || person.id !== trip.author_id)
        .map((person) => ({ id: person.id, entraOid: person.entraOid })),
    ];

    for (const person of recipients) {
      await deliverOnce(
        {
          template: 'K15',
          channel: 'teams',
          tripId: trip.id,
          recipient: { employeeId: person.id },
          dedupeKey: `K15:trip:${trip.id}:${day}:employee:${person.id}`,
        },
        () => sendCard(person.id, person.entraOid, card),
      );
    }
  }

  return trips.length;
}

export interface RemindersResult {
  /** Выездов на завтра, по которым напомнили. */
  dayBefore: number;
  /** Поездок с несданными ключами. */
  overdue: number;
  /** Кому ушла утренняя сводка рецепции. */
  reception: number;
}

export async function runReminders(now = new Date()): Promise<RemindersResult> {
  return {
    dayBefore: await remindDayBefore(now),
    overdue: await remindOverdue(now),
    reception: await notifyReceptionDay(now),
  };
}
