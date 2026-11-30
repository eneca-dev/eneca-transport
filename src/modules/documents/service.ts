import 'server-only';

import { getDb } from '@/config/supabase';
import { retireTripCards } from '@/modules/notifications/retire';

import { notifyDocsReady } from './notify';

/**
 * Отметка «Документы готовы».
 *
 * Отдельно от Server Action, потому что то же самое делает кнопка в карточке
 * К3: нажатие приходит в вебхук бота, где токена вкладки нет, а сотрудник уже
 * определён. Держать это в двух местах значит однажды поправить одно и забыть
 * другое.
 */

export type DocsReadyOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: string;
      /**
       * Отказ не из-за ошибки: то же самое уже сделали раньше. Карточке в чате
       * этого достаточно, чтобы убрать кнопки, а не оставлять их на новую
       * попытку.
       */
      settled?: true;
    };

interface DocsStateRow {
  docs_ready_at: string | null;
  docs_recheck_required: boolean;
  employees: { display_name: string } | null;
}

export async function setDocsReady(
  tripId: number,
  employeeId: string,
): Promise<DocsReadyOutcome> {
  const db = getDb();
  const now = new Date().toISOString();

  /**
   * Второе нажатие на ту же кнопку.
   *
   * Карточка К2 остаётся в чате с кнопками и после того, как финотдел отметил
   * документы во вкладке: Teams о вкладке ничего не знает. Без этой проверки
   * повторное нажатие перезаписывало бы, кто и когда отметил, добавляло второе
   * событие в журнал и — самое неприятное — снимало отметку о повторной
   * проверке, которую никто не делал.
   *
   * Когда проверка нужна заново (`docs_recheck_required`), нажатие как раз и
   * означает «проверил ещё раз» — такое проходит.
   */
  const { data: state, error: stateError } = await db
    .from('trips')
    .select('docs_ready_at, docs_recheck_required, employees!trips_docs_ready_by_fkey(display_name)')
    .eq('id', tripId)
    .maybeSingle<DocsStateRow>();

  if (stateError) {
    console.error(`Поездка #${tripId}: не удалось прочитать отметку о документах`, stateError);
    return { ok: false, reason: 'Не удалось прочитать заявку. Попробуйте ещё раз.' };
  }

  if (state && state.docs_ready_at !== null && !state.docs_recheck_required) {
    const who = state.employees?.display_name;
    return {
      ok: false,
      settled: true,
      reason: who
        ? `Документы по этой заявке уже отмечены готовыми: ${who}.`
        : 'Документы по этой заявке уже отмечены готовыми.',
    };
  }

  // Статус меняется только у заявки, которая ещё не выехала: после выдачи
  // ключей отметка документов уже ничего не меняет.
  const { data: updated, error } = await db
    .from('trips')
    .update({
      status: 'docs_ready',
      docs_ready_at: now,
      docs_ready_by: employeeId,
      docs_recheck_required: false,
      updated_at: now,
    })
    .eq('id', tripId)
    .in('status', ['booked', 'docs_ready'])
    .select('id')
    .returns<{ id: number }[]>();

  if (error) {
    console.error(`Поездка #${tripId}: не удалось отметить документы`, error);
    return { ok: false, reason: 'Не получилось сохранить. Попробуйте ещё раз.' };
  }

  if ((updated ?? []).length === 0) {
    return {
      ok: false,
      reason: 'Заявка уже закрыта, отменена или в поездке — отметка ничего не изменит.',
    };
  }

  const { error: eventError } = await db.from('trip_events').insert({
    trip_id: tripId,
    kind: 'docs_ready',
    payload: {},
    actor_employee: employeeId,
  });

  if (eventError) {
    console.error(`Поездка #${tripId}: событие о документах не записано`, eventError);
  }

  await notifyDocsReady(tripId);

  // Карточка К2 с кнопкой «Документы готовы» лежит в чате у каждого
  // финотдела: заменяем её итогом, иначе кнопку нажмут ещё раз.
  await retireTripCards(tripId, ['K3'], {
    title: 'Документы готовы',
    note: 'Отметку уже поставили — автор получил сообщение забрать документы и ключи на рецепции.',
  });

  return { ok: true };
}
