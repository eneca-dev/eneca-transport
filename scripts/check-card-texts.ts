/**
 * Проверка текстов карточек без отправки: карточки собираются из выдуманных
 * данных, и в тексте ищутся обязательные и запрещённые фразы.
 *
 *   npx tsx --conditions=react-server scripts/check-card-texts.ts
 */
import { cardK1, cardK3, cardK5, cardK7, cardK12 } from '@/lib/bots/cards';

import type { TripCardData } from '@/lib/bots/cards';

const base: TripCardData = {
  id: 1,
  startsAt: '2026-12-15T06:00:00Z',
  endsAt: '2026-12-15T15:00:00Z',
  route: 'Гомель',
  contract: 'Д-1',
  purpose: 'обмеры',
  carLabel: 'Polo 1111 AA-7',
  driverLabel: null,
  authorName: 'Автор',
  participantNames: ['Участник'],
  needsDocuments: true,
  authorTravels: false,
};

let failed = 0;

function text(card: unknown): string {
  return JSON.stringify(card);
}

function check(name: string, card: unknown, has: string[], hasNot: string[] = []): void {
  const body = text(card);
  const missing = has.filter((phrase) => !body.includes(phrase));
  const extra = hasNot.filter((phrase) => body.includes(phrase));
  const ok = missing.length === 0 && extra.length === 0;
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (missing.length) console.log(`      нет: ${missing.join(' | ')}`);
  if (extra.length) console.log(`      лишнее: ${extra.join(' | ')}`);
}

const confirmation = ['подтвержд', 'подтвердил', 'не дошло', 'Telegram'];

check('К7 автору (сам не едет): срок возврата и одометр', cardK7(base, '15.12 18:00', 10000, true),
  ['Вернуть машину нужно до 15.12 18:00', 'показание одометра'], confirmation);
check('К7 участнику: без срока возврата и одометра', cardK7(base, '15.12 18:00', 10000, false),
  ['Хорошей поездки', 'Ответственный', 'Автор'], ['Вернуть', 'одометр', 'сдач', ...confirmation]);
check('К7 автору поездки с водителем: только срок', cardK7({ ...base, driverLabel: 'Водитель' }, '15.12 18:00', 10000, true),
  ['Вернуть машину нужно до'], ['показание одометра', ...confirmation]);

check('К3 новая заявка', cardK3(base, 1, 'new'), ['новая заявка', 'Документы готовы'], ['изменилась']);
check('К3 изменена до готовности документов', cardK3(base, 2, 'changed', ['Даты: было А, стало Б']),
  ['заявка изменилась', 'Готовьте документы по актуальным данным', 'Даты: было А, стало Б', 'Документы готовы'],
  ['новая заявка', 'неактуален']);
check('К3 изменена после готовности', cardK3(base, 3, 'recheck', ['Машина: X → Y']),
  ['нужна повторная проверка', 'Прежний комплект документов неактуален', 'Машина: X → Y'], ['новая заявка']);

check('К1 с водителем: без запроса подтверждения', cardK1({ ...base, driverLabel: 'Водитель', authorTravels: true }),
  ['забронирована', 'ключи рецепция выдаст водителю'], confirmation);
check('К1 по Минску: документы не нужны', cardK1({ ...base, needsDocuments: false }),
  ['по Минску', 'документы не нужны', 'Ключи — на рецепции'], ['Документы подготовит финотдел']);

check('К5 по Минску: без строки «Документы»', cardK5({ ...base, needsDocuments: false }, 'Завтра', '09:00', false),
  ['Ключи — на рецепции'], ['ещё готовят', 'Документы']);

check('К12 перенос: без упоминания водителя и подтверждения', cardK12(base, 'rescheduled', 'Время: было А, стало Б', true),
  ['перенесена', 'Время: было А, стало Б'], confirmation);

console.log(failed === 0 ? '\nВсе проверки пройдены.' : `\nНе пройдено: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
