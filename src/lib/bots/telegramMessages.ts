import { formatPeriod } from '@/lib/datetime';
import { tripLabel, tripLabelFrom } from '@/modules/trips/tripLabel';

import type { TripRef } from '@/modules/trips/tripLabel';

/**
 * Тексты сообщений Telegram-бота водителя (Т1–Т6).
 *
 * Без разметки: у водителя телефон, и сообщение должно читаться с первого
 * взгляда, без форматирования, которое Telegram может не показать.
 */

export interface AssignmentMessage {
  tripId: number;
  startsAt: string;
  endsAt: string;
  route: string;
  carLabel: string | null;
  /** Автор заявки: за поездку отвечает он, и водителю это нужно знать. */
  responsible: string;
  /** Участники без автора. */
  passengers: string[];
  contract: string;
  purpose: string;
}

/**
 * Т1: водителя назначили на поездку.
 *
 * Договор и цель здесь не для порядка: на объекте водителя спрашивают, по
 * какому договору приехали. Ответственного он должен знать, чтобы было к кому
 * обратиться на месте.
 */
export function messageT1(trip: AssignmentMessage): string {
  const lines = [
    tripLabel(trip.tripId, new Date(trip.startsAt), new Date(trip.endsAt)),
    formatPeriod(new Date(trip.startsAt), new Date(trip.endsAt)),
    trip.route,
    '',
    `Машина: ${trip.carLabel ?? 'не указана'}`,
    `Ответственный: ${trip.responsible}`,
  ];

  if (trip.passengers.length > 0) {
    lines.push(`Пассажиры: ${trip.passengers.join(', ')}`);
  }

  lines.push(`Договор: ${trip.contract}`, `Цель: ${trip.purpose}`);

  return lines.join('\n');
}

/**
 * Т1 без последней строки с просьбой подтвердить.
 *
 * Нужен там, где отвечать уже нечего: водитель ответил сам или за него
 * подтвердила АХО. Сами данные поездки при этом остаются — водитель к ним
 * возвращается, чтобы вспомнить время и машину.
 */
function assignmentFacts(trip: AssignmentMessage): string {
  return messageT1(trip).split('\n').slice(0, -2).join('\n');
}

/** Чем заменить Т1 после ответа: кнопки убираются, выбор остаётся в тексте. */
export function messageT1Answered(trip: AssignmentMessage, confirmed: boolean): string {
  const tail = confirmed
    ? 'Вы подтвердили поездку. Напомню накануне выезда.'
    : 'Вы отказались от поездки. АХО уведомлено и назначит замену.';

  return [assignmentFacts(trip), '', tail].join('\n');
}

/**
 * АХО подтвердила поездку за водителя.
 *
 * Данные поездки повторяются полностью: водитель мог договориться по телефону и
 * сообщение с назначением не читать вовсе, а ехать ему всё равно по этим
 * времени, маршруту и машине.
 */
export function messageDriverConfirmedByAho(trip: AssignmentMessage): string {
  return [
    assignmentFacts(trip),
    '',
    'АХО подтвердила эту поездку за вас — отвечать в боте не нужно.',
    'Если ехать не получится, сообщите в АХО.',
  ].join('\n');
}

/**
 * Т5: возврат по шагам.
 *
 * Разговор ведётся короткими сообщениями, а не одной формой: у водителя
 * телефон, и заполнять три поля в одном сообщении неудобно.
 */

export function messageT5Odometer(
  ref: TripRef,
  odometerStartKm: number,
  responsible: string | null = null,
): string {
  const lines = [`${ref.label}. Время возврата.`, ref.route];

  if (responsible) {
    lines.push(`Ответственный: ${responsible}.`);
  }

  lines.push(
    '',
    'Введите показание одометра.',
    `Начальное — ${odometerStartKm.toLocaleString('ru-RU')} км.`,
  );

  return lines.join('\n');
}

export function messageT5Condition(odometerKm: number, distanceKm: number): string {
  return [
    `Записал: ${odometerKm.toLocaleString('ru-RU')} км, пробег ${distanceKm.toLocaleString('ru-RU')} км.`,
    '',
    'Всё в порядке с машиной?',
  ].join('\n');
}

/** Т5: заправка во время поездки — как в бумажном журнале выездов. */
export function messageT5Fuel(): string {
  return [
    'Заправляли машину в этой поездке?',
    'Если да — напишите, сколько литров, например «35» или «35,5». Если нет — нажмите кнопку.',
  ].join('\n');
}

export function messageT5FuelPlace(): string {
  return 'Где заправлялись? Напишите АЗС или адрес, например «Белоруснефть на Карницкого», или нажмите «Пропустить».';
}

export function messageT5Note(conditionOk: boolean): string {
  return conditionOk
    ? [
        'Есть примечание? Мусор, забытые вещи, повреждения.',
        'Напишите текстом или нажмите «Пропустить».',
      ].join('\n')
    : ['Что с машиной? Напишите коротко — передам в АХО.'].join('\n');
}

export function messageT5Done(hasNote: boolean): string {
  return [
    hasNote ? 'Спасибо, передал в АХО.' : 'Спасибо.',
    'Сдайте ключи на рецепции — поездка закроется, когда их примут.',
  ].join('\n');
}

/** Т5: показание меньше начального. */
export function messageT5TooLow(odometerStartKm: number): string {
  return [
    `Это меньше начального показания (${odometerStartKm.toLocaleString('ru-RU')} км).`,
    '',
    'Проверьте цифры на приборной панели и введите снова.',
  ].join('\n');
}

/** Т6: поездка закрыта. */
export function messageT6(ref: TripRef, distanceKm: number): string {
  return `${ref.label} закрыта. Пробег ${distanceKm.toLocaleString('ru-RU')} км.`;
}

export interface DriverTripLine {
  tripId: number;
  startsAt: string;
  endsAt: string;
  route: string;
  carLabel: string | null;
  /**
   * Молчание дольше 15 минут отдельного состояния здесь не получает: от
   * водителя в обоих случаях ждут одного и того же — ответа. «Подтверждение
   * просрочено» говорило бы, что отвечать уже поздно, а это неправда.
   */
  status:
    | 'ожидает подтверждения'
    | 'вы отказались'
    | 'подтверждена'
    | 'в пути'
    | 'закрыта';
}

/** Ответ на кнопку «Мои поездки». */
export function messageMyTrips(trips: DriverTripLine[]): string {
  if (trips.length === 0) {
    return 'Поездок за вами пока нет. Сообщу, как только назначат.';
  }

  const lines = trips.map((trip) =>
    [
      `${tripLabelFrom(trip.tripId, trip.startsAt, trip.endsAt)} · ${trip.status}`,
      `${formatPeriod(new Date(trip.startsAt), new Date(trip.endsAt))} · ${trip.route}`,
      trip.carLabel ?? 'машина не указана',
    ].join('\n'),
  );

  return ['Ваши поездки:', '', lines.join('\n\n')].join('\n');
}

export interface DriverDayTrip extends DriverTripLine {
  /** Автор заявки: водителю нужно знать, к кому обращаться на месте. */
  responsible: string | null;
}

/**
 * Календарь водителя: подпись над сеткой месяца.
 *
 * Счётчик написан как «Поездок: 3», а не «3 поездки»: так не нужно
 * согласовывать окончание, и при одной поездке строка не выглядит ошибкой.
 *
 * В подпись попадают только те кружки, которые в этом месяце действительно
 * встретились. Полный список из четырёх строк там, где помечен один день,
 * читать перестают.
 */
export function messageDriverMonth(
  monthLabel: string,
  tripCount: number,
  legend: string[],
): string {
  if (tripCount === 0 && legend.length === 0) {
    return [
      `Ваш график на ${monthLabel}.`,
      '',
      'В этом месяце за вами ничего нет. Стрелками можно посмотреть другие месяцы.',
    ].join('\n');
  }

  return [
    `Ваш график на ${monthLabel}.`,
    `Поездок: ${tripCount}.`,
    '',
    legend.join('   '),
    '',
    'Нажмите помеченный день, чтобы посмотреть.',
  ].join('\n');
}

/** Календарь водителя: один день. */
export function messageDriverDay(
  dayLabel: string,
  trips: DriverDayTrip[],
  away: string | null = null,
): string {
  if (trips.length === 0) {
    return away ? `${dayLabel}\n\n${away}` : `${dayLabel} — поездок нет.`;
  }

  const blocks = trips.map((trip) => {
    const lines = [
      `${tripLabelFrom(trip.tripId, trip.startsAt, trip.endsAt)} · ${trip.status}`,
      `${formatPeriod(new Date(trip.startsAt), new Date(trip.endsAt))} · ${trip.route}`,
      trip.carLabel ?? 'машина не указана',
    ];

    if (trip.responsible) {
      lines.push(`Ответственный: ${trip.responsible}`);
    }

    return lines.join('\n');
  });

  // Отметка об отсутствии идёт первой: если она совпала с поездкой, это
  // нестыковка, и водитель должен увидеть её раньше, чем маршрут.
  const head = away ? [dayLabel, '', away] : [dayLabel];

  return [...head, '', blocks.join('\n\n')].join('\n');
}

/** Нажали день без поездок: всплывающая подсказка, сообщение не меняется. */
export function messageDriverFreeDay(dayLabel: string): string {
  return `${dayLabel} — поездок нет.`;
}

/** Т3: накануне выезда, 17:00. */
export function messageT3(
  ref: TripRef,
  when: string,
  departure: string,
  carLabel: string | null,
  responsible: string | null = null,
): string {
  const lines = [
    `${when} ${ref.label}.`,
    ref.route,
    '',
    `Выезд ${departure}.`,
  ];

  lines.push(`Машина: ${carLabel ?? 'не указана'}.`);

  if (responsible) {
    lines.push(`Ответственный: ${responsible}.`);
  }

  // Без имени: человек на рецепции меняется, а сообщения остаются.
  lines.push('Ключи на рецепции.');

  return lines.join('\n');
}

/** Т4: поездка изменена, отменена или водитель снят. */
export function messageT4(
  ref: TripRef,
  what: string,
  needsNewConfirmation: boolean,
): string {
  const lines = [`${ref.label}: ${what}.`, ref.route];

  if (needsNewConfirmation) {
    lines.push('', 'Сейчас пришлю новый запрос подтверждения.');
  }

  return lines.join('\n');
}
