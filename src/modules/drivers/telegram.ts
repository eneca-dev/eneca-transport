import 'server-only';

import { randomInt } from 'node:crypto';

import { getDb } from '@/config/supabase';
import {
  acceptFuel,
  acceptFuelPlace,
  acceptNote,
  acceptOdometer,
  askReturnStep,
  listDriverTrips,
} from '@/modules/trips/driverReturn';

import { currentMinskMonth, driverMonthReply } from './calendar';
import { driverByChat } from './queries';

import type { BotReply } from '@/modules/trips/driverReturn';

/**
 * Привязка Telegram водителя.
 *
 * Telegram не позволяет боту написать первым тому, кто ему не писал. Поэтому
 * первый шаг всегда делает водитель: открывает бота и вводит код, который АХО
 * выдала в Э9. Пока код не введён, ни одно сообщение Т1–Т6 до водителя дойти
 * не может — привязка обязательна до первой поездки.
 *
 * Бот публичный: его находят поиском в Telegram. Значит код может вводить кто
 * угодно, и защита строится на двух вещах — длине кода и ограничении попыток.
 */

/** Сколько живёт код привязки. Задано спецификацией. */
const CODE_LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * Шесть знаков вместо четырёх из примера в спецификации: четырёхзначных кодов
 * всего 10 000, и они перебираются за минуты. Шесть — миллион, и вместе с
 * ограничением попыток перебор становится бессмысленным. Диктовать по телефону
 * по-прежнему удобно.
 */
const CODE_DIGITS = 6;

export interface IssuedCode {
  code: string;
  expiresAt: string;
}

/** Кто написал боту. Имя нужно АХО, чтобы сверить, что код ввёл водитель. */
export interface TelegramSender {
  chatId: number;
  /** Приватный чат или группа: привязка разрешена только в приватном. */
  isPrivate: boolean;
  username: string | null;
  displayName: string | null;
}

/**
 * Выдать код водителю. Прежние неиспользованные коды этого водителя удаляются:
 * действующий код всегда один, иначе непонятно, какой диктовать.
 */
export async function issueCode(driverId: string, createdBy: string): Promise<IssuedCode> {
  const db = getDb();

  await db.from('driver_link_codes').delete().eq('driver_id', driverId).is('used_at', null);

  const expiresAt = new Date(Date.now() + CODE_LIFETIME_MS).toISOString();
  const min = 10 ** (CODE_DIGITS - 1);
  const max = 10 ** CODE_DIGITS;

  // Совпадение с уже выданным кодом возможно, поэтому несколько попыток:
  // столкновение отсекает первичный ключ.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = String(randomInt(min, max));
    const { error } = await db
      .from('driver_link_codes')
      .insert({ code, driver_id: driverId, expires_at: expiresAt, created_by: createdBy });

    if (!error) {
      return { code, expiresAt };
    }
    if (error.code !== '23505') {
      throw new Error(`Не удалось выдать код: ${error.message}`);
    }
  }

  throw new Error('Не удалось подобрать свободный код. Попробуйте ещё раз.');
}

const CODE_PATTERN = new RegExp(`^\\d{${CODE_DIGITS}}$`);

/**
 * Ответ бота на сообщение водителя. Отправку делает вебхук.
 *
 * Порядок проверок важен. Код привязки — шесть цифр, показание одометра тоже
 * цифры. Поэтому сначала смотрим, не привязан ли уже этот чат, и только у
 * непривязанного считаем цифры кодом. Иначе водитель с шестизначным одометром
 * привязывался бы заново вместо сдачи машины.
 */
export async function replyToDriver(sender: TelegramSender, text: string): Promise<BotReply> {
  const message = text.trim();
  const driver = sender.isPrivate ? await driverByChat(sender.chatId) : null;

  if (driver) {
    // Регистр не важен: кнопка присылает «Календарь», но водитель может и
    // набрать «календарь» руками — отвечать на это примечанием к возврату
    // было бы непонятно.
    const command = message.toLowerCase();

    if (command === 'мои поездки') {
      return listDriverTrips(driver.id);
    }

    if (command === 'календарь' || command === 'график') {
      return driverMonthReply(driver.id, currentMinskMonth());
    }

    if (/^\d+$/.test(message)) {
      const odometer = await acceptOdometer(driver.id, message);
      if (odometer) {
        return odometer;
      }
    }

    // Текст на шаге заправки — литры, на следующем — место заправки.
    const fuel = await acceptFuel(driver.id, message);
    if (fuel) {
      return fuel;
    }

    const place = await acceptFuelPlace(driver.id, message);
    if (place) {
      return place;
    }

    // Любой другой текст во время возврата — это примечание.
    const note = await acceptNote(driver.id, message);
    if (note) {
      return note;
    }

    const step = await askReturnStep(driver.id);
    if (step) {
      return step;
    }

    return {
      text: [
        `Вы подключены как ${driver.full_name}.`,
        '',
        'Назначения придут сюда сами. «Мои поездки» — что за вами сейчас, ' +
          '«Календарь» — ваш график по месяцам.',
      ].join('\n'),
      withKeyboard: true,
    };
  }

  if (CODE_PATTERN.test(message)) {
    // В группе привязка запрещена: иначе назначения на поездки с фамилиями
    // пассажиров ушли бы всем участникам чата.
    if (!sender.isPrivate) {
      return { text: 'Код вводится только в личной переписке с ботом, не в группе.' };
    }
    return { text: await bindByCode(message, sender), withKeyboard: true };
  }

  if (message.startsWith('/start')) {
    return {
      text: [
        'Это бот командировок ЭНЭКА. Через него приходят назначения на поездки.',
        '',
        `Введите код из ${CODE_DIGITS} цифр, который выдали в АХО.`,
      ].join('\n'),
    };
  }

  return {
    text: `Пока вы не подключены. Введите код из ${CODE_DIGITS} цифр, который выдали в АХО.`,
  };
}

/** Привязать чат к водителю по коду. */
async function bindByCode(code: string, sender: TelegramSender): Promise<string> {
  const { data, error } = await getDb().rpc('bind_telegram_driver', {
    p_chat: sender.chatId,
    p_code: code,
    p_username: sender.username,
    p_display_name: sender.displayName,
  });
  if (error || !data) {
    console.error('Telegram: не удалось выполнить привязку', { code: error?.code });
    return 'Привязка временно недоступна. Попробуйте позже.';
  }
  if (data.status === 'blocked') {
    return 'Слишком много неверных попыток. Попробуйте через час.';
  }
  if (data.status === 'invalid') {
    return 'Код не подошёл: он действует сутки и вводится один раз. Попросите в АХО новый.';
  }
  if (data.status !== 'linked' || typeof data.name !== 'string') {
    return 'Привязка временно недоступна. Попробуйте позже.';
  }
  return `Вы подключены как ${data.name}. Сюда будут приходить назначения на поездки.`;
}
