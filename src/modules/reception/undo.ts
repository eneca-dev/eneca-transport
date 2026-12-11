import 'server-only';

import { getDb } from '@/config/supabase';
import { formatMoment } from '@/lib/datetime';
import { retireTripCards } from '@/modules/notifications/retire';
import { unavailableResourceMessage } from '@/modules/trips/availability';

/**
 * Отмена ошибочной выдачи и ошибочного приёма ключей (решение 10.12).
 *
 * Сама отмена — функции базы `undo_keys_issue` и `undo_trip_close`: поездка
 * и одометр машины меняются в одной транзакции. Здесь только перевод ответа
 * в человеческий текст и замена карточек в чатах, которые после отмены врут.
 */

export type UndoOutcome = { ok: true } | { ok: false; reason: string };

interface RpcResult {
  status: string;
}

const ISSUE_REASONS: Record<string, string> = {
  not_found: 'Заявка не найдена.',
  closed: 'Ключи по этой поездке уже приняты. Сначала отмените приём.',
  not_issued: 'Ключи по этой заявке не выдавались.',
};

const CLOSE_REASONS: Record<string, string> = {
  not_found: 'Заявка не найдена.',
  not_closed: 'Эта поездка не закрыта — отменять нечего.',
  no_start_odometer: 'У поездки нет начального показания одометра. Обратитесь в АХО.',
  car_issued_after:
    'Машину после этого уже выдали по другой заявке. Отменить приём нельзя: её показание ' +
    'стало началом следующей поездки.',
  odometer_changed_after:
    'Показание одометра машины после приёма уже меняли. Отменить приём нельзя — ' +
    'исправьте показание в карточке поездки.',
  booking_conflict:
    'Освободившееся время машины уже забронировали. Отменить приём нельзя, пока та бронь стоит.',
  driver_conflict:
    'Водителя этой поездки уже назначили на другую на это время. Отменить приём нельзя, пока ' +
    'та поездка стоит.',
};

/** Отменить выдачу: заявка возвращается в состояние до выдачи. */
export async function undoIssue(tripId: number, employeeId: string): Promise<UndoOutcome> {
  const { data, error } = await getDb().rpc('undo_keys_issue', {
    p_trip_id: tripId,
    p_actor: employeeId,
  });

  if (error) {
    // Машину за время поездки поставили в ремонт или водителя отметили
    // недоступным — триггер не даёт вернуть заявку в бронь.
    if (unavailableResourceMessage(error)) {
      return {
        ok: false,
        reason: error.message === 'trip_driver_unavailable'
          ? 'Отменить выдачу нельзя: водитель недоступен на даты поездки или выведен из ' +
            'справочника. Обратитесь в АХО.'
          : 'Отменить выдачу нельзя: машина в ремонте на даты поездки или выведена из ' +
            'справочника. Обратитесь в АХО.',
      };
    }
    console.error(`Поездка #${tripId}: не удалось отменить выдачу`, error);
    return { ok: false, reason: 'Не получилось отменить выдачу. Попробуйте ещё раз.' };
  }

  const result = data as RpcResult | null;

  if (result?.status !== 'undone') {
    return { ok: false, reason: ISSUE_REASONS[result?.status ?? ''] ?? 'Не получилось отменить выдачу.' };
  }

  const when = formatMoment(new Date());

  // «Хорошей поездки» и просьбы внести возврат больше не правда: поездки нет.
  await retireTripCards(tripId, ['K7'], {
    title: 'Выдача ключей отменена',
    note: `Рецепция отменила выдачу ${when}. Поездка снова ждёт выдачи ключей.`,
  });
  await retireTripCards(tripId, ['K8', 'K18'], {
    title: 'Выдача ключей отменена',
    note: `Вносить данные возврата не нужно: выдачу отменили ${when}.`,
  });

  return { ok: true };
}

/** Отменить приём: поездка снова в пути, одометр машины — прежний. */
export async function undoClose(tripId: number, employeeId: string): Promise<UndoOutcome> {
  const { data, error } = await getDb().rpc('undo_trip_close', {
    p_trip_id: tripId,
    p_actor: employeeId,
  });

  if (error) {
    console.error(`Поездка #${tripId}: не удалось отменить приём`, error);
    return { ok: false, reason: 'Не получилось отменить приём. Попробуйте ещё раз.' };
  }

  const result = data as RpcResult | null;

  if (result?.status !== 'undone') {
    return { ok: false, reason: CLOSE_REASONS[result?.status ?? ''] ?? 'Не получилось отменить приём.' };
  }

  // «Поездка закрыта» в чате автора больше не правда.
  await retireTripCards(tripId, ['K9'], {
    title: 'Приём ключей отменён',
    note: `Рецепция отменила приём ${formatMoment(new Date())}. Поездка снова в пути.`,
  });

  return { ok: true };
}
