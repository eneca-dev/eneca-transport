import 'server-only';

import { getDb } from '@/config/supabase';
import { formatMoment } from '@/lib/datetime';

/**
 * Кто внёс данные возврата.
 *
 * Берётся из истории показаний: каждое внесение и исправление до приёма
 * ключей пишет туда строку `return` с автором. Последняя строка и есть
 * действующее значение, а её автор — единственный, кто может его исправить
 * (решение 10.12: данные вносит один человек).
 */

export interface ReturnAuthor {
  /** `null` — внёс водитель в Telegram. */
  employeeId: string | null;
  name: string;
  at: string;
}

interface ReadingRow {
  trip_id: number;
  entered_by_employee: string | null;
  created_at: string;
  employees: { display_name: string } | null;
  drivers: { full_name: string } | null;
}

export async function loadReturnAuthors(tripIds: number[]): Promise<Map<number, ReturnAuthor>> {
  const result = new Map<number, ReturnAuthor>();

  if (tripIds.length === 0) {
    return result;
  }

  const { data, error } = await getDb()
    .from('odometer_readings')
    .select(
      'trip_id, entered_by_employee, created_at, ' +
        'employees!odometer_readings_entered_by_employee_fkey(display_name), drivers(full_name)',
    )
    .in('trip_id', tripIds)
    .eq('kind', 'return')
    .order('created_at', { ascending: false })
    .returns<ReadingRow[]>();

  if (error) {
    console.error('Не удалось прочитать, кто внёс данные возврата', error);
    return result;
  }

  for (const row of data ?? []) {
    if (!result.has(row.trip_id)) {
      result.set(row.trip_id, {
        employeeId: row.entered_by_employee,
        name: row.employees?.display_name ?? row.drivers?.full_name ?? 'неизвестно',
        at: row.created_at,
      });
    }
  }

  return result;
}

/** Отказ второму: кто и когда уже внёс данные. */
export function alreadyEnteredReason(entered: ReturnAuthor | null): string {
  if (!entered) {
    return 'Данные возврата уже внесены.';
  }

  return (
    `Данные возврата уже внесены: ${entered.name}, ${formatMoment(new Date(entered.at))}. ` +
    'Исправить их до приёма ключей может только тот, кто вносил.'
  );
}
