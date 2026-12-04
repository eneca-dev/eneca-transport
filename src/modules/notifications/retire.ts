import 'server-only';

import { getDb } from '@/config/supabase';
import { cardDone, cardOutdatedDocs } from '@/lib/bots/cards';
import { updateCard } from '@/lib/bots/teamsSender';

/**
 * Погасить кнопки у карточек, по которым решение уже принято.
 *
 * Карточка в Teams живёт вечно и ничего не знает о том, что происходит во
 * вкладке. Нажали «Документы готовы» во вкладке — в чате та же кнопка
 * осталась нажимаемой, и человек честно жмёт её второй раз.
 *
 * Поэтому у каждого отправленного сообщения хранится `external_message_id`
 * (ради этого столбец и заведён), и после действия карточка заменяется
 * итогом — без кнопок. Это косметика поверх защиты, а не вместо неё:
 * повторное нажатие всё равно обязано получать отказ в самой службе, потому
 * что карточку могли не успеть заменить, а Telegram и вовсе отдельный канал.
 *
 * Ошибки не выбрасываются: несработавшая правка сообщения не повод отменять
 * действие, которое уже записано в базу.
 */

interface SentRow {
  id: number;
  recipient_employee: string | null;
  external_message_id: string | null;
  payload: Record<string, unknown>;
}

interface ChatRow {
  employee_id: string;
  conversation_id: string;
  service_url: string;
}

export interface RetireOptions {
  /** Заголовок карточки-итога: «54/23.07 · документы готовы». */
  title: string;
  /** Что именно произошло: «Отметил финотдел, 30.11 14:05». */
  note: string;
  throughDocsRevision?: number;
  outdatedDocs?: boolean;
}

/**
 * Заменить карточки поездки, отправленные в Teams по этим шаблонам.
 *
 * Возвращает, сколько сообщений удалось заменить, — нужно только журналу.
 */
export async function retireTripCards(
  tripId: number,
  templates: string[],
  { title, note, throughDocsRevision, outdatedDocs }: RetireOptions,
): Promise<number> {
  const db = getDb();

  const { data: rows, error } = await db
    .from('notifications')
    .select('id, recipient_employee, external_message_id, payload')
    .eq('trip_id', tripId)
    .eq('channel', 'teams')
    .in('template', templates)
    .not('sent_at', 'is', null)
    .not('external_message_id', 'is', null)
    .returns<SentRow[]>();

  if (error) {
    console.error(`Поездка #${tripId}: не удалось прочитать отправленные карточки`, error);
    return 0;
  }

  // Уже заменённые пропускаем: иначе каждое следующее изменение заявки
  // переписывало бы одни и те же сообщения заново.
  const pending = (rows ?? []).filter(
    (row) => row.recipient_employee !== null && row.payload?.retired !== true && (
      throughDocsRevision === undefined ||
      typeof row.payload?.docsRevision !== 'number' ||
      row.payload.docsRevision <= throughDocsRevision
    ),
  );

  if (pending.length === 0) {
    return 0;
  }

  const { data: chats, error: chatsError } = await db
    .from('teams_conversations')
    .select('employee_id, conversation_id, service_url')
    .in('employee_id', pending.map((row) => row.recipient_employee as string))
    .returns<ChatRow[]>();

  if (chatsError) {
    console.error(`Поездка #${tripId}: не удалось прочитать чаты получателей`, chatsError);
    return 0;
  }

  const chatByEmployee = new Map((chats ?? []).map((chat) => [chat.employee_id, chat]));
  let replaced = 0;

  for (const row of pending) {
    const chat = chatByEmployee.get(row.recipient_employee as string);

    if (!chat || !row.external_message_id) {
      continue;
    }

    try {
      await updateCard(
        chat.conversation_id,
        chat.service_url,
        row.external_message_id,
        outdatedDocs ? cardOutdatedDocs(tripId) : cardDone(title, [], note),
      );
      replaced += 1;
    } catch (updateError) {
      // Сообщение могли удалить, а чат — пересоздать. Это не ошибка действия.
      console.error(`Карточка ${row.id} не заменилась`, updateError);
      continue;
    }

    const { error: markError } = await db
      .from('notifications')
      .update({ payload: { ...row.payload, retired: true } })
      .eq('id', row.id);

    if (markError) {
      console.error(`Карточка ${row.id}: отметка о замене не записалась`, markError);
    }
  }

  return replaced;
}
