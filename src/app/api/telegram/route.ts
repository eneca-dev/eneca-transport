import { z } from 'zod';

import { DRIVER_TELEGRAM_ENABLED } from '@/config/app';
import { serverEnv } from '@/config/env';
import { secretMatches } from '@/lib/jobs/auth';
import { sendTelegramMessage } from '@/lib/bots/telegram';
import { replyToDriver } from '@/modules/drivers/telegram';
import { handleDriverCallback } from '@/modules/trips/notifyDriver';

import type { TelegramSender } from '@/modules/drivers/telegram';

const chatSchema = z.object({ id: z.number().int(), type: z.string().optional() });
const updateSchema = z.object({
  update_id: z.number().int().nonnegative().optional(),
  message: z.object({
    chat: chatSchema,
    text: z.string().optional(),
    from: z.object({
      username: z.string().optional(),
      first_name: z.string().optional(),
      last_name: z.string().optional(),
    }).optional(),
  }).optional(),
  callback_query: z.object({
    id: z.string().min(1),
    data: z.string().optional(),
    message: z.object({ message_id: z.number().int(), chat: chatSchema }).optional(),
  }).optional(),
}).refine((update) => update.update_id !== undefined || update.message || update.callback_query);

/**
 * Вебхук Telegram-бота водителей. Telegram возвращает секрет в заголовке —
 * это единственная защита адреса, поэтому проверяется до разбора тела.
 *
 * Два вида обновлений: текстовые сообщения (привязка по коду) и нажатия кнопок
 * под сообщением (`callback_query` — ответ на Т1).
 */
export async function POST(request: Request) {
  if (!secretMatches(request.headers.get('x-telegram-bot-api-secret-token'), serverEnv.telegramWebhookSecret)) {
    return new Response(null, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return new Response(null, { status: 400 });
  const update = parsed.data;

  // Водители Telegram не используют (решение 10.12): данные возврата вносит
  // рецепция, подтверждений нет. Бот молчит и ничего не меняет — иначе
  // водитель с привязанным ботом перезаписал бы данные рецепции или
  // «отказался» от поездки, о которой договорились по телефону. 200, а не
  // ошибка: на ошибку Telegram повторяет доставку.
  if (!DRIVER_TELEGRAM_ENABLED) {
    return new Response(null, { status: 200 });
  }

  try {
    const callback = update.callback_query;

    if (callback?.data && callback.message) {
      await handleDriverCallback({
        callbackId: callback.id,
        chatId: callback.message.chat.id,
        messageId: callback.message.message_id,
        data: callback.data,
      });
      return new Response(null, { status: 200 });
    }

    const message = update.message;

    if (message?.text) {
      const sender: TelegramSender = {
        chatId: message.chat.id,
        // Тип чата отсутствует только в неизвестном нам виде обновления — тогда
        // считаем чат групповым и привязку не делаем.
        isPrivate: message.chat.type === 'private',
        username: message.from?.username ?? null,
        displayName:
          [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || null,
      };

      const reply = await replyToDriver(sender, message.text);
      await sendTelegramMessage(sender.chatId, reply.text, {
        buttons: reply.buttons,
        rows: reply.rows,
        withKeyboard: reply.withKeyboard,
      });
    }
  } catch (error) {
    // Отвечаем 200: при ошибке Telegram повторяет доставку того же обновления,
    // и водитель получил бы несколько одинаковых сообщений.
    console.error('Telegram-бот: не удалось обработать обновление', error);
  }

  return new Response(null, { status: 200 });
}
