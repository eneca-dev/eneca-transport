import {
  DRIVER_TELEGRAM_ENABLED,
  documentsDeepLink,
  screenDeepLink,
  tripDeepLink,
} from '@/config/app';
import { formatPeriod } from '@/lib/datetime';
import { tripLabelFrom } from '@/modules/trips/tripLabel';

import type { TabScreen } from '@/config/app';

/**
 * Адаптивные карточки Teams-бота (К1–К16).
 *
 * Кнопки — только `Action.Submit` и `Action.OpenUrl`. `Action.Execute`
 * использовать нельзя: ответ на invoke через `processActivityDirect` не
 * возвращается, и карточка зависает в состоянии «загрузка».
 *
 * Структуру держим единообразной: заголовок, строки «ключ — значение»,
 * кнопки. Так шестнадцать карточек выглядят как одно приложение, а не как
 * шестнадцать разных.
 */

const CARD_VERSION = '1.4';

export interface CardFact {
  title: string;
  value: string;
}

/** Строка выпадающего списка: машина или водитель. */
export interface CardChoice {
  id: string;
  label: string;
}

/**
 * Выпадающий список в карточке.
 *
 * Список свободных машин или водителей считается в момент отправки. Пока
 * карточка лежит в чате, выбранного могут занять — тогда служба откажет с
 * причиной, как на третьем шаге Э2. Это не ошибка карточки, а обычный ход.
 */
interface CardChoiceInput {
  id: string;
  label: string;
  placeholder: string;
  choices: CardChoice[];
}

interface CardOptions {
  title: string;
  /** Короткая строка под заголовком: даты и маршрут. */
  subtitle?: string;
  facts: CardFact[];
  /** Текст после полей — объяснение или просьба. */
  note?: string;
  /** Выпадающий список после текста. */
  choice?: CardChoiceInput;
  actions?: CardAction[];
}

export type CardAction =
  | { kind: 'open'; title: string; tripId: number }
  | { kind: 'documents'; title: string; tripId: number }
  /** Вкладка целиком или её экран: `screen` не задан — начало вкладки. */
  | { kind: 'screen'; title: string; screen?: TabScreen }
  | {
      kind: 'submit';
      title: string;
      data: Record<string, unknown>;
      style?: 'positive' | 'destructive';
    };

function toAction(action: CardAction): Record<string, unknown> {
  if (action.kind === 'open' || action.kind === 'documents') {
    return {
      type: 'Action.OpenUrl',
      title: action.title,
      url: action.kind === 'documents' ? documentsDeepLink(action.tripId) : tripDeepLink(action.tripId),
    };
  }
  if (action.kind === 'screen') {
    return {
      type: 'Action.OpenUrl',
      title: action.title,
      url: screenDeepLink(action.screen),
    };
  }
  return {
    type: 'Action.Submit',
    title: action.title,
    style: action.style,
    data: action.data,
  };
}

/** Общий каркас карточки. */
export function buildCard({
  title,
  subtitle,
  facts,
  note,
  choice,
  actions,
}: CardOptions): unknown {
  const body: Record<string, unknown>[] = [
    { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', wrap: true },
  ];

  if (subtitle) {
    body.push({ type: 'TextBlock', text: subtitle, isSubtle: true, wrap: true, spacing: 'None' });
  }

  if (facts.length > 0) {
    body.push({ type: 'FactSet', facts });
  }

  if (note) {
    body.push({ type: 'TextBlock', text: note, wrap: true });
  }

  if (choice && choice.choices.length > 0) {
    body.push({
      type: 'Input.ChoiceSet',
      id: choice.id,
      label: choice.label,
      placeholder: choice.placeholder,
      // Выбор обязателен: без него нажатие означало бы «назначить первого в
      // списке», чего человек не выбирал. Сервер проверяет это ещё раз.
      isRequired: true,
      errorMessage: 'Выберите из списка',
      choices: choice.choices.map((item) => ({ title: item.label, value: item.id })),
    });
  }

  return {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: CARD_VERSION,
    body,
    actions: (actions ?? []).map(toAction),
  };
}

/** Данные поездки, из которых собираются карточки. */
export interface TripCardData {
  id: number;
  startsAt: string;
  endsAt: string;
  route: string;
  contract: string;
  purpose: string;
  carLabel: string | null;
  driverLabel: string | null;
  authorName: string;
  participantNames: string[];
  /** Нужны документы финотдела. Не задано — нужны, как у всех заявок до 10.12. */
  needsDocuments?: boolean;
  /** Автор едет сам. Не задано — едет. */
  authorTravels?: boolean;
}

/** Кто едет: участники и автор, если он едет сам. */
export function travelerNames(trip: TripCardData): string[] {
  return trip.authorTravels === false
    ? trip.participantNames
    : [trip.authorName, ...trip.participantNames];
}

/** Что забрать на рецепции перед выездом. */
function pickupNote(trip: TripCardData): string {
  const documents = trip.needsDocuments !== false;
  if (trip.driverLabel) {
    return documents
      ? 'Документы — на рецепции перед выездом, ключи рецепция выдаст водителю.'
      : 'Ключи рецепция выдаст водителю.';
  }
  return documents
    ? 'Документы и ключи — на рецепции перед выездом.'
    : 'Ключи — на рецепции перед выездом.';
}

function period(trip: TripCardData): string {
  return formatPeriod(new Date(trip.startsAt), new Date(trip.endsAt));
}

/**
 * Название поездки — «Гомель/01.12». Стоит в заголовке каждой карточки: в
 * списке чатов видно именно его, а «Поездка #127» не говорит ничего.
 */
function label(trip: TripCardData): string {
  return tripLabelFrom(trip.id, trip.startsAt, trip.endsAt);
}

/**
 * Подпись под заголовком: время и полный маршрут.
 *
 * Номера здесь нет. Поездку узнают по названию в заголовке, а номер не читают
 * и не диктуют: он остаётся адресом страницы и ключом в базе.
 */
function subline(trip: TripCardData): string {
  return `${period(trip)} · ${trip.route}`;
}

/** К1: автору, бронь создана. */
export function cardK1(trip: TripCardData): unknown {
  return buildCard({
    title: `${label(trip)} · забронирована`,
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
      { title: 'Договор', value: trip.contract },
      trip.authorTravels === false
        ? { title: 'Едут', value: trip.participantNames.join(', ') }
        : {
            title: 'Участники',
            value: trip.participantNames.length > 0 ? trip.participantNames.join(', ') : 'только вы',
          },
      { title: 'Поездка', value: trip.needsDocuments === false ? 'по Минску' : 'в область' },
    ],
    note: [
      trip.driverLabel && DRIVER_TELEGRAM_ENABLED ? 'Водителю отправлен запрос подтверждения.' : null,
      trip.needsDocuments === false
        ? 'Поездка по Минску: документы не нужны.'
        : 'Документы подготовит финотдел.',
      pickupNote(trip),
    ].filter((line): line is string => line !== null).join(' '),
    actions: [
      { kind: 'open', title: 'Открыть', tripId: trip.id },
      {
        // Кнопка не отменяет сразу: в ответ приходит вопрос отдельной
        // карточкой. Отмена освобождает бронь и рассылает К12 и Т4 — делать
        // это от одного случайного нажатия в чате нельзя.
        kind: 'submit',
        title: 'Отменить',
        style: 'destructive',
        data: { action: 'trip_cancel_ask', tripId: trip.id },
      },
    ],
  });
}

/**
 * Вопрос перед отменой: приходит в ответ на «Отменить» в К1.
 *
 * Отдельной карточкой, а не вложенной: вложенные карточки и скрытые блоки в
 * Teams ведут себя по-разному в разных клиентах, а замена карточки у нас уже
 * работает и проверена. Прежняя карточка остаётся на месте — случайное
 * нажатие ничего не меняет.
 */
export function cardCancelConfirm(
  tripId: number,
  startsAt: string,
  endsAt: string,
  route: string,
): unknown {
  return buildCard({
    title: `Отменить ${tripLabelFrom(tripId, startsAt, endsAt)}?`,
    subtitle: `${formatPeriod(new Date(startsAt), new Date(endsAt))} · ${route}`,
    facts: [],
    note:
      'Машина и водитель освободятся, участники, рецепция и финотдел получат уведомление. ' +
      'Вернуть отменённую заявку нельзя — её придётся оформить заново.',
    actions: [
      {
        kind: 'submit',
        title: 'Да, отменить',
        style: 'destructive',
        data: { action: 'trip_cancel', tripId },
      },
      {
        kind: 'submit',
        title: 'Оставить',
        data: { action: 'trip_cancel_abort', tripId },
      },
    ],
  });
}

/**
 * К3: финотделу — новая или изменённая заявка.
 *
 * Кнопка «Документы готовы» прямо в карточке: по требованиям финотдел
 * отмечает готовность, и заставлять его для этого открывать вкладку —
 * лишний шаг на каждой заявке.
 */
/**
 * `state`: `new` — заявку только что создали; `changed` — изменили, пока
 * документы ещё не были готовы; `recheck` — изменили после отметки «готовы».
 */
export function cardK3(
  trip: TripCardData,
  docsRevision: number,
  state: 'new' | 'changed' | 'recheck',
  changes: string[] = [],
): unknown {
  const recheck = state === 'recheck';
  return buildCard({
    title: recheck
      ? `${label(trip)} · изменилась, нужна повторная проверка`
      : state === 'changed'
        ? `${label(trip)} · заявка изменилась`
        : `${label(trip)} · новая заявка`,
    subtitle: subline(trip),
    facts: [
      {
        title: 'Едут',
        value: travelerNames(trip).join(', '),
      },
      ...(trip.authorTravels === false
        ? [{ title: 'Оформил', value: `${trip.authorName} (сам не едет)` }]
        : []),
      { title: 'Договор', value: trip.contract },
      { title: 'Цель', value: trip.purpose },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
    ],
    // Перечень изменений в карточке, а не только во вкладке: финотдел должен
    // понимать, что перепроверять, не открывая приложение.
    note: state === 'new'
      ? undefined
      : [
          recheck
            ? 'Прежний комплект документов неактуален.'
            : 'Готовьте документы по актуальным данным.',
          ...(changes.length > 0 ? ['', 'Изменилось:', ...changes.map((line) => `• ${line}`)] : []),
        ].join('\n'),
    actions: [
      {
        kind: 'submit',
        title: 'Документы готовы',
        style: 'positive',
        data: { action: 'docs_ready', tripId: trip.id, docsRevision },
      },
      { kind: 'documents', title: 'Открыть заявку', tripId: trip.id },
    ],
  });
}

/**
 * К7: автору — ключи выданы.
 *
 * Без кнопок: по требованиям это уведомление, а не запрос действия. Главное
 * в нём — срок возврата, поэтому он в заголовке, а не в полях.
 */
export function cardK7(
  trip: TripCardData,
  returnBy: string,
  odometerStartKm: number,
  /**
   * Автор отвечает за возврат, даже если сам не ехал (решение 10.12).
   * Участникам срок возврата и одометр не пишутся: вносить данные возврата и
   * сдавать машину — не их дело, и просьба об этом их только запутает.
   */
  forAuthor = true,
): unknown {
  if (!forAuthor) {
    return buildCard({
      title: 'Хорошей поездки.',
      subtitle: subline(trip),
      facts: [
        { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
        { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
        { title: 'Ответственный', value: trip.authorName },
      ],
      actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
    });
  }

  return buildCard({
    title: 'Хорошей поездки.',
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
      {
        title: 'Одометр при выдаче',
        value: `${odometerStartKm.toLocaleString('ru-RU')} км`,
      },
    ],
    // С водителем показание вносит рецепция (решение 10.12): едущим его
    // записывать незачем.
    note: trip.driverLabel && !DRIVER_TELEGRAM_ENABLED
      ? `Вернуть машину нужно до ${returnBy}.`
      : `Вернуть машину нужно до ${returnBy}. При возврате понадобится показание одометра — запишите его перед сдачей ключей.`,
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/** К4: едущим — документы готовы. */
export function cardK4(trip: TripCardData): unknown {
  return buildCard({
    title: `${label(trip)} · документы готовы`,
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
    ],
    note: pickupNote(trip),
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/**
 * К8: автору поездки без водителя — пора оформить возврат.
 *
 * Поля прямо в карточке: по требованиям здесь одометр, «всё в порядке?» и
 * примечание. Человеку не нужно открывать вкладку, чтобы сдать машину, —
 * он отвечает там, где получил напоминание.
 *
 * Значения полей Teams присылает вместе с данными кнопки, поэтому отдельно
 * их передавать не надо.
 */
export function cardK8(
  trip: TripCardData,
  odometerStartKm: number,
  repeat = false,
): unknown {
  return {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: CARD_VERSION,
    body: [
      {
        type: 'TextBlock',
        text: repeat
          ? `${label(trip)} · ключи ещё не сданы`
          : `${label(trip)} · время возврата`,
        weight: 'Bolder',
        size: 'Medium',
        wrap: true,
      },
      {
        type: 'TextBlock',
        text: subline(trip),
        isSubtle: true,
        wrap: true,
        spacing: 'None',
      },
      {
        type: 'Input.Text',
        id: 'odometer',
        label: 'Показание одометра, км',
        placeholder: String(odometerStartKm),
        style: 'tel',
      },
      {
        type: 'TextBlock',
        text: `При выдаче было ${odometerStartKm.toLocaleString('ru-RU')} км`,
        isSubtle: true,
        wrap: true,
        spacing: 'None',
      },
      // Без style: 'tel' — на телефонной клавиатуре iPhone нет запятой, и
      // «35,5» не ввести.
      {
        type: 'Input.Text',
        id: 'fuelLiters',
        label: 'Заправка, литры',
        placeholder: 'необязательно, например 35,5',
      },
      {
        type: 'Input.Text',
        id: 'fuelPlace',
        label: 'Место заправки',
        placeholder: 'необязательно',
      },
      // Вопрос стоит над примечанием и кнопками «Да» / «Есть замечание»:
      // ответ на него — эти кнопки, к заправке он не относится.
      {
        type: 'TextBlock',
        text: 'Всё в порядке с машиной?',
        weight: 'Bolder',
        wrap: true,
        spacing: 'Medium',
      },
      {
        type: 'Input.Text',
        id: 'note',
        label: 'Примечание',
        placeholder: 'мусор, забытые вещи, повреждения — необязательно',
        isMultiline: true,
      },
      {
        type: 'TextBlock',
        text: 'После отправки сдайте ключи на рецепции — поездка закроется, когда их примут.',
        isSubtle: true,
        wrap: true,
      },
    ],
    // Две кнопки вместо переключателя и «Отправить», как в требованиях: «Да,
    // Есть замечание, Отправить». Ответ о состоянии машины приходит в данных
    // нажатой кнопки, а поля карточки Teams присылает вместе с ними — поэтому
    // одометр и примечание отправляются тем же нажатием.
    actions: [
      {
        type: 'Action.Submit',
        title: 'Да, всё в порядке',
        style: 'positive',
        data: { action: 'trip_return', tripId: trip.id, condition: 'ok' },
      },
      {
        type: 'Action.Submit',
        title: 'Есть замечание',
        data: { action: 'trip_return', tripId: trip.id, condition: 'remark' },
      },
    ],
  };
}

/**
 * К5: автору — накануне выезда, 17:00.
 *
 * `when` — «Завтра», «В субботу» и т. п.: начало строки считается от минских
 * суток выезда.
 */
export function cardK5(
  trip: TripCardData,
  when: string,
  departure: string,
  docsReady: boolean,
): unknown {
  return buildCard({
    title: `${when}: ${label(trip)}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Выезд', value: departure },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
      // Главное в этой карточке: из-за документов человек утром не уедет.
      ...(trip.needsDocuments === false
        ? []
        : [{ title: 'Документы', value: docsReady ? 'готовы' : 'ещё готовят' }]),
    ],
    // Имени сотрудника в тексте нет намеренно: человек на рецепции меняется,
    // а сообщения остаются. То же правило, что с адресатом К14 — роль, не имя.
    note: docsReady || trip.needsDocuments === false
      ? pickupNote(trip)
      : 'Документы ещё не готовы, а без них ключи не выдают. Если выезд ранний, напомните финотделу сегодня.',
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/** К15: автору и АХО — ключи не сданы. */
/** Строка сводки рецепции: слева время и действие, справа поездка. */
export interface ReceptionLine {
  /** «Выдать 07:00», «Просрочено с 06.12 19:00». */
  when: string;
  /** «54/07.12 · Polo 1646 · Петров». */
  what: string;
}

export interface ReceptionSummary {
  /** «7 декабря, понедельник». */
  day: string;
  issues: ReceptionLine[];
  returns: ReceptionLine[];
  early: ReceptionLine[];
  overdue: ReceptionLine[];
}

/**
 * Сколько строк помещается в карточку.
 *
 * Остальное считается и называется числом: сводка нужна, чтобы человек понял,
 * много ли сегодня работы, а разбираться он идёт на экран.
 */
const SUMMARY_LIMIT = 10;

/**
 * К6: утренняя сводка рецепции.
 *
 * Порядок строк тот же, что на экране Э4 — выдача, возврат, досрочные,
 * просроченные. Карточка и экран должны называть одно и то же одинаково,
 * иначе человек ищет в списке то, чего там нет.
 */
export function cardK6(summary: ReceptionSummary): unknown {
  const lines = [...summary.issues, ...summary.returns, ...summary.early, ...summary.overdue];
  const shown = lines.slice(0, SUMMARY_LIMIT);
  const hidden = lines.length - shown.length;
  const toAccept = summary.returns.length + summary.early.length;

  const counts = [
    summary.issues.length > 0 ? `выдать ${summary.issues.length}` : null,
    toAccept > 0 ? `принять ${toAccept}` : null,
    summary.overdue.length > 0 ? `просрочено ${summary.overdue.length}` : null,
  ].filter((part): part is string => part !== null);

  const note = hidden > 0
    ? `И ещё ${hidden} — на экране рецепции.`
    : summary.overdue.length > 0
      ? 'Просроченные остаются в списке, пока ключи не приняты.'
      : undefined;

  return buildCard({
    title: 'Рецепция: сегодня',
    subtitle: `${summary.day} · ${counts.join(' · ')}`,
    facts: shown.map((line) => ({ title: line.when, value: line.what })),
    note,
    actions: [{ kind: 'screen', title: 'Открыть экран рецепции', screen: 'reception' }],
  });
}

export function cardK15(trip: TripCardData, returnBy: string, odometerIn: boolean): unknown {
  return buildCard({
    title: odometerIn
      ? `${label(trip)} · ключи ждут приёма`
      : `${label(trip)} · ключи не сданы`,
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? '—' },
      { title: 'Вернуть надо было', value: returnBy },
      { title: 'Ответственный', value: trip.authorName },
      { title: 'Одометр', value: odometerIn ? 'передан' : 'не передан' },
    ],
    note: odometerIn
      ? 'Показание уже передано — осталось принять ключи на рецепции.'
      : 'Машина числится занятой, пока ключи не приняты на рецепции.',
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/**
 * К18: рецепции — поездка с водителем должна вернуться, внесите данные.
 *
 * Водители Telegram не используют (решение 10.12): одометр, состояние и
 * заправку у водителя спрашивает рецепция и вносит сама. Карточка уходит
 * всей рецепции, а вносит один — у остальных её заменяет итог с именем.
 * Полей в карточке нет намеренно: два человека, заполнившие одну форму в
 * чате, — ровно то, чего здесь надо избежать. Ввод — на экране рецепции.
 */
export function cardK18(
  trip: TripCardData,
  returnBy: string,
  driverPhone: string | null,
  repeat = false,
): unknown {
  return buildCard({
    title: repeat
      ? `${label(trip)} · данные возврата так и не внесены`
      : `${label(trip)} · время возврата`,
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? '—' },
      { title: 'Водитель', value: trip.driverLabel ?? '—' },
      ...(driverPhone ? [{ title: 'Телефон', value: driverPhone }] : []),
      { title: 'Вернуть', value: returnBy },
    ],
    note:
      'Узнайте у водителя показание одометра, состояние машины и заправку и внесите их ' +
      'на экране рецепции — кнопкой «Принять».',
    actions: [{ kind: 'screen', title: 'Открыть экран рецепции', screen: 'reception' }],
  });
}

/** Что случилось с заявкой — для К12 и Т4. */
export type TripChange = 'rescheduled' | 'cancelled' | 'driver_changed' | 'data_changed';

export const CHANGE_LABEL: Record<TripChange, string> = {
  rescheduled: 'перенесена',
  cancelled: 'отменена',
  driver_changed: 'сменился водитель',
  data_changed: 'изменены данные',
};

/**
 * К12: всем участникам поездки — заявка изменилась.
 *
 * Одна карточка на все случаи: отмену, перенос и правку данных. Разные
 * карточки на каждое изменение означали бы четыре почти одинаковых текста,
 * которые разъедутся при первой же правке.
 */
export function cardK12(
  trip: TripCardData,
  change: TripChange,
  details: string,
  docsRecheck: boolean,
): unknown {
  return buildCard({
    title: `${label(trip)} · ${CHANGE_LABEL[change]}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Что изменилось', value: details },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
    ],
    note: docsRecheck
      ? 'Документы отправлены на повторную проверку — финотдел подтвердит готовность заново.'
      : undefined,
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/** Чем затронута бронь: машину забрали в ремонт или водитель стал недоступен. */
export interface BookingAffected {
  kind: 'car' | 'driver';
  /** Свободные на эти даты машины или водители — посчитаны при отправке. */
  free: CardChoice[];
  /**
   * Список посчитать не удалось. Тогда нельзя писать «свободных нет»: человек
   * перестанет искать замену, хотя она может быть.
   */
  unknownFree?: boolean;
}

/**
 * К13: автору и АХО — бронь затронута.
 *
 * Машину отправили в ремонт или водитель стал недоступен на эти даты. Бронь
 * при этом сохраняется: решение за человеком, а не за системой.
 *
 * Замена выбирается прямо здесь, как требуют требования («Выбрать другую» и
 * «Назначить водителя»). Список свободных считается при отправке: машин и
 * водителей у компании единицы, и выпадающий список из трёх строк читается
 * даже на телефоне. Водителя назначает только АХО — автору в этом случае
 * остаётся «Открыть».
 */
export function cardK13(
  trip: TripCardData,
  reason: string,
  forAho: boolean,
  affected: BookingAffected,
): unknown {
  const mayChoose = affected.kind === 'car' || forAho;
  const canChoose = mayChoose && affected.free.length > 0;

  const note = ((): string => {
    if (canChoose) {
      return affected.kind === 'car'
        ? 'Выберите другую машину из списка — бронь переедет на неё.'
        : DRIVER_TELEGRAM_ENABLED
          ? 'Назначьте другого водителя из списка — ему уйдёт запрос подтверждения.'
          : 'Назначьте другого водителя из списка и предупредите его по телефону.';
    }
    if (mayChoose && affected.unknownFree) {
      return 'Кто свободен на эти даты — видно в заявке. Поездку можно также перенести или отменить.';
    }
    if (mayChoose) {
      return affected.kind === 'car'
        ? 'Свободных машин на эти даты нет. Откройте заявку — поездку можно перенести или отменить.'
        : 'Свободных водителей на эти даты нет. Откройте заявку — поездку можно перенести или отменить.';
    }
    return 'Другого водителя назначит АХО. Откройте заявку, если поездку нужно перенести или отменить.';
  })();

  const actions: CardAction[] = [];

  if (canChoose) {
    actions.push(
      affected.kind === 'car'
        ? {
            kind: 'submit',
            title: 'Выбрать другую',
            style: 'positive',
            data: { action: 'car_change', tripId: trip.id },
          }
        : {
            kind: 'submit',
            title: 'Назначить водителя',
            style: 'positive',
            data: { action: 'driver_assign', tripId: trip.id },
          },
    );
  }

  actions.push({ kind: 'open', title: 'Открыть', tripId: trip.id });

  return buildCard({
    title: `${label(trip)} · бронь затронута`,
    subtitle: subline(trip),
    facts: [
      { title: 'Что случилось', value: reason },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
      { title: 'Автор', value: trip.authorName },
    ],
    note,
    choice: canChoose
      ? affected.kind === 'car'
        ? {
            id: 'carId',
            label: 'Свободные машины на эти даты',
            placeholder: 'Выберите машину',
            choices: affected.free,
          }
        : {
            id: 'driverId',
            label: 'Свободные водители на эти даты',
            placeholder: 'Выберите водителя',
            choices: affected.free,
          }
      : undefined,
    actions,
  });
}

/** К9: автору — поездка закрыта. */
export function cardK9(trip: TripCardData, distanceKm: number, odometerEndKm: number): unknown {
  return buildCard({
    title: `${label(trip)} · закрыта`,
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? '—' },
      { title: 'Пробег', value: `${distanceKm.toLocaleString('ru-RU')} км` },
      { title: 'Одометр при сдаче', value: `${odometerEndKm.toLocaleString('ru-RU')} км` },
    ],
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/**
 * К10: АХО — замечание или примечание при возврате.
 *
 * Кнопки разные по смыслу. Примечание (забытые вещи, мусор) достаточно
 * принять к сведению. Замечание по машине требует решения: в ремонт или
 * ничего страшного.
 */
export function cardK10(
  trip: TripCardData,
  author: string,
  text: string,
  isRemark: boolean,
): unknown {
  return buildCard({
    title: isRemark
      ? `Замечание по машине: ${trip.carLabel ?? '—'}`
      : `Примечание после поездки: ${trip.carLabel ?? '—'}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Написал', value: author },
      { title: 'Текст', value: text || '—' },
    ],
    actions: isRemark
      ? [
          {
            kind: 'submit',
            title: 'В ремонт',
            style: 'destructive',
            data: { action: 'car_to_repair', tripId: trip.id },
          },
          {
            kind: 'submit',
            title: 'Исправлено',
            data: { action: 'remark_handled', tripId: trip.id },
          },
        ]
      : [
          {
            kind: 'submit',
            title: 'Принято',
            data: { action: 'remark_handled', tripId: trip.id },
          },
        ],
  });
}

/**
 * К11 при исправлении после закрытия: прежнее значение, новое и причина.
 *
 * Отдельная карточка от «меньше начального»: там ошибка не сохранена и дело
 * закрыто, а здесь значение изменено, и АХО должна видеть, кто и зачем.
 */
export function cardK11Correction(
  trip: TripCardData,
  correctedBy: string,
  previousKm: number,
  newKm: number,
  reason: string,
  affectedLater: number,
): unknown {
  return buildCard({
    title: `Одометр исправлен: ${trip.carLabel ?? '—'}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Исправил', value: correctedBy },
      { title: 'Было', value: `${previousKm.toLocaleString('ru-RU')} км` },
      { title: 'Стало', value: `${newKm.toLocaleString('ru-RU')} км` },
      { title: 'Причина', value: reason },
    ],
    note:
      affectedLater > 0
        ? `После этой поездки у машины есть ещё ${affectedLater} закрытых поездок. ` +
          'Их показания не изменены — проверьте, не нужно ли исправить и их.'
        : undefined,
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/**
 * К11: АХО — показание одометра меньше начального.
 *
 * Ошибочное значение не сохраняется, поэтому карточка нужна не для решения,
 * а чтобы АХО знала: кто-то ввёл невозможное число. Повторяющиеся случаи по
 * одной машине — повод проверить сам одометр.
 */
export function cardK11(
  trip: TripCardData,
  enteredBy: string,
  startKm: number,
  enteredKm: number,
): unknown {
  return buildCard({
    title: `Одометр меньше начального: ${trip.carLabel ?? '—'}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Ввёл', value: enteredBy },
      { title: 'Начальное', value: `${startKm.toLocaleString('ru-RU')} км` },
      { title: 'Введено', value: `${enteredKm.toLocaleString('ru-RU')} км` },
    ],
    note: 'Значение не сохранено, человека попросили ввести заново.',
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/**
 * К19: АХО и рецепции — пробег за поездку больше обычного.
 *
 * Значение сохранено: ошибиться могло и начальное показание, и запрет
 * не дал бы сдать машину. Карточка — чтобы сверить с приборной панелью,
 * пока машина на месте.
 */
export function cardK19(
  trip: TripCardData,
  enteredBy: string,
  startKm: number,
  endKm: number,
  limitText: string,
): unknown {
  return buildCard({
    title: `Большой пробег: ${trip.carLabel ?? '—'}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Внёс', value: enteredBy },
      { title: 'При выдаче', value: `${startKm.toLocaleString('ru-RU')} км` },
      { title: 'При возврате', value: `${endKm.toLocaleString('ru-RU')} км` },
      { title: 'Пробег', value: `${(endKm - startKm).toLocaleString('ru-RU')} км — ${limitText}` },
    ],
    note:
      'Значение сохранено. Сверьте его с одометром машины: если ошибка, до приёма ключей ' +
      'его исправляет тот, кто вносил, после — АХО через «Исправить показание».',
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/**
 * К16: автору — к выезду нет подтверждённого водителя.
 *
 * Два решения: ехать самому или отменить. До выбора бронь автомобиля
 * сохраняется, об этом сказано в карточке: иначе человек думает, что уже всё
 * потеряно, и бронирует заново.
 */
export function cardK16(trip: TripCardData, driverState: string): unknown {
  return buildCard({
    title: `${label(trip)} · водителя нет`,
    subtitle: subline(trip),
    facts: [
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: `${trip.driverLabel ?? 'не назначен'} — ${driverState}` },
    ],
    note:
      'Бронь автомобиля сохраняется, пока вы не решили. ' +
      'Поедете без водителя или отменить поездку?',
    actions: [
      {
        kind: 'submit',
        // Название из требований. «Поеду сам» было понятнее как решение, но
        // в журнале, в К12 и в Э3 это состояние называется «без водителя», и
        // два названия одного и того же читались как разные вещи.
        title: 'Без водителя',
        style: 'positive',
        data: { action: 'trip_without_driver', tripId: trip.id },
      },
      {
        kind: 'submit',
        title: 'Отменить поездку',
        style: 'destructive',
        data: { action: 'trip_cancel', tripId: trip.id },
      },
      { kind: 'open', title: 'Открыть', tripId: trip.id },
    ],
  });
}

/**
 * Карточка справки в ответ на сообщение сотрудника.
 *
 * Бот не ведёт переписку: заявки оформляются во вкладке. Но отвечать на
 * «здравствуйте» стеной текста «идите во вкладку» — значит оставить человека
 * искать её самому. Поэтому ответ — кнопки, которые открывают вкладку сразу
 * на нужном экране.
 *
 * Переключить вкладку за человека бот не может: в Teams такого нет. Нажатие
 * на кнопку — единственный способ его туда перенести.
 *
 * Кнопок по ролям: у человека без роли три, у АХО пять, и у всех ещё «Как
 * пользоваться». Больше шести Teams
 * сворачивает в «…», поэтому разделы, до которых и так есть меню внутри
 * вкладки, здесь не повторяются.
 */
export function cardWelcome(knownEmployee: boolean, roles: readonly string[]): unknown {
  const has = (role: string): boolean => roles.includes(role);

  const actions: CardAction[] = [
    { kind: 'screen', title: 'Новая поездка', screen: 'new' },
    { kind: 'screen', title: 'Мои поездки' },
  ];

  if (has('reception') || has('aho')) {
    actions.push({ kind: 'screen', title: 'Рецепция', screen: 'reception' });
  }
  if (has('finance') || has('aho')) {
    actions.push({ kind: 'screen', title: 'Документы', screen: 'documents' });
  }
  // Календарь открыт всем (решение 22.12): свободную машину человек смотрит сам.
  actions.push({ kind: 'screen', title: 'Календарь', screen: 'calendar' });

  actions.push({ kind: 'screen', title: 'Как пользоваться', screen: 'help' });

  const note = [
    'Сюда приходят бронь, готовность документов, выдача ключей и возврат. Отвечать мне не нужно.',
    '',
    'Заявки оформляются во вкладке — кнопки ниже открывают её сразу на нужном экране.',
  ];

  // Справочник сотрудников обновляется раз в сутки. Пока человека в нём нет,
  // карточки до него не дойдут, и знать об этом лучше сразу.
  if (!knownEmployee) {
    note.push(
      '',
      'Вас пока нет в справочнике сотрудников — он обновляется раз в сутки. Если карточки не приходят и завтра, напишите в АХО.',
    );
  }

  return buildCard({
    title: 'Командировки и служебные машины',
    facts: [],
    note: note.join('\n'),
    actions,
  });
}

/** Строка списка поездок в ответе бота на команду «Мои поездки». */
export interface TripLine {
  /** Название поездки: «Гомель/01.12». Номер в чате не нужен. */
  label: string;
  period: string;
  route: string;
  state: string;
  /** Что требуется от того, кто спросил. `null` — ждут не его. */
  waitingFor: string | null;
}

/**
 * Ответ на команду «Мои поездки».
 *
 * Бот отвечает списком, а не кнопкой «откройте вкладку»: человек спросил
 * «что у меня», и ответ должен быть ответом. Подробности и действия — во
 * вкладке, ссылка на неё внизу.
 *
 * Показываются первые несколько: карточка на двадцать поездок не читается, а
 * прокрутки в чате у неё нет.
 */
export function cardMyTrips(lines: TripLine[], hidden: number): unknown {
  const body: Record<string, unknown>[] = [
    {
      type: 'TextBlock',
      text: lines.length > 0 ? 'Ваши поездки' : 'Поездок за вами нет',
      weight: 'Bolder',
      size: 'Medium',
      wrap: true,
    },
  ];

  if (lines.length === 0) {
    body.push({
      type: 'TextBlock',
      text: 'Оформить заявку можно во вкладке — кнопка ниже.',
      wrap: true,
      isSubtle: true,
    });
  }

  for (const line of lines) {
    body.push({
      type: 'TextBlock',
      text: `**${line.label}** · ${line.period}`,
      wrap: true,
      spacing: 'Medium',
    });
    body.push({
      type: 'TextBlock',
      text: `${line.route} · ${line.state}`,
      wrap: true,
      isSubtle: true,
      spacing: 'None',
    });

    if (line.waitingFor) {
      body.push({
        type: 'TextBlock',
        text: `От вас: ${line.waitingFor}`,
        wrap: true,
        spacing: 'None',
      });
    }
  }

  if (hidden > 0) {
    body.push({
      type: 'TextBlock',
      text: `И ещё ${hidden} — в разделе «Мои поездки».`,
      wrap: true,
      isSubtle: true,
      spacing: 'Medium',
    });
  }

  return {
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    type: 'AdaptiveCard',
    version: CARD_VERSION,
    body,
    actions: [
      toAction({ kind: 'screen', title: 'Открыть список' }),
      toAction({ kind: 'screen', title: 'Новая поездка', screen: 'new' }),
    ],
  };
}

/** Ответ на команду «Новая поездка». */
export function cardNewTrip(): unknown {
  return buildCard({
    title: 'Новая поездка',
    facts: [],
    note:
      'Заявка оформляется во вкладке: три шага — данные поездки, выбор машины и водителя, ' +
      'проверка. Открыть её за вас я не могу, в Teams такого нет — нажмите кнопку.',
    actions: [{ kind: 'screen', title: 'Открыть форму заявки', screen: 'new' }],
  });
}

/** Карточка после нажатия: результат и время, кнопок больше нет. */
export function cardDone(title: string, facts: CardFact[], result: string): unknown {
  return buildCard({
    title,
    facts,
    note: result,
  });
}

export function cardOutdatedDocs(tripId: number): unknown {
  return buildCard({
    title: 'Заявка изменилась',
    facts: [],
    note: 'Откройте актуальную заявку, чтобы проверить документы.',
    actions: [{ kind: 'documents', title: 'Открыть заявку', tripId }],
  });
}

/**
 * К14: АХО — водитель отказался или не подтвердил за 15 минут.
 *
 * Молчание и отказ — разные случаи, и решения у них разные. Отказ окончателен:
 * нужен другой водитель. Молчание чаще всего значит, что водитель за рулём, и
 * АХО решает его звонком — поэтому у молчания есть кнопка «Подтвердить за
 * водителя», а у отказа её нет.
 *
 * Выбор водителя на месте карточка не предлагает: список свободных водителей
 * в адаптивной карточке нечитаем на телефоне. Бронь автомобиля сохраняется, об
 * этом сказано прямо в карточке, чтобы АХО не бросилась бронировать заново.
 */
/**
 * АХО: сообщение водителю не дошло.
 *
 * Не К-карточка из требований: там этого случая нет вовсе. Появилась потому,
 * что бот Telegram не может написать первым тому, кто не вводил код, и до
 * сих пор об этом не знал никто — пропуск оставался строкой в журнале.
 *
 * Автору такое не показывается: код выдаёт АХО, и сделать с этим он ничего
 * не может.
 */
export function cardUndelivered(
  label: string,
  tripId: number,
  route: string,
  driverName: string,
  what: string,
): unknown {
  return buildCard({
    title: `${label} · водителю не дошло сообщение`,
    subtitle: route,
    facts: [
      { title: 'Водитель', value: driverName },
      { title: 'Не доставлено', value: what },
      { title: 'Причина', value: 'не подключён Telegram' },
    ],
    note:
      'Выдайте код в разделе «Водители» и передайте его водителю. ' +
      'Пока он не подключён, бот до него не достучится — о поездке придётся сказать голосом.',
    actions: [
      { kind: 'open', title: 'Открыть поездку', tripId },
      { kind: 'screen', title: 'Водители', screen: 'drivers' },
    ],
  });
}

export function cardK14(
  trip: TripCardData,
  driverName: string,
  reason: 'declined' | 'timeout',
): unknown {
  const actions: CardAction[] = [];

  if (reason === 'timeout') {
    actions.push({
      kind: 'submit',
      title: 'Подтвердить за водителя',
      data: { action: 'driver_confirm_aho', tripId: trip.id },
      style: 'positive',
    });
  }

  actions.push({ kind: 'open', title: 'Назначить другого', tripId: trip.id });

  return buildCard({
    title:
      reason === 'declined'
        ? `${label(trip)} · водитель отказался`
        : `${label(trip)} · от водителя нет ответа`,
    subtitle: subline(trip),
    facts: [
      { title: 'Водитель', value: driverName },
      {
        title: 'Что случилось',
        value: reason === 'declined' ? 'отказался' : 'не ответил за 15 минут',
      },
      { title: 'Автор заявки', value: trip.authorName },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
    ],
    note:
      reason === 'declined'
        ? 'Бронь автомобиля сохранена — нужно назначить другого водителя.'
        : 'Бронь автомобиля сохранена. Водитель всё ещё может подтвердить сам — ' +
          'кнопки у него в боте работают.',
    actions,
  });
}

/**
 * АХО: водитель подтвердил сам, уже после 15 минут.
 *
 * Отправляется только тем, кто получил К14: иначе АХО ищет замену человеку,
 * который тем временем согласился ехать.
 */
export function cardDriverLateConfirm(trip: TripCardData, driverName: string): unknown {
  return buildCard({
    title: `${label(trip)} · водитель подтвердил`,
    subtitle: subline(trip),
    facts: [
      { title: 'Водитель', value: driverName },
      { title: 'Что случилось', value: 'ответил позже 15 минут' },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
    ],
    note: 'Замена больше не нужна.',
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

/** К2: участнику, его добавили в поездку. */
/**
 * К17: АХО и рецепции — новая заявка создана.
 *
 * Сверх шестнадцати карточек из спецификации: без неё АХО и рецепция узнавали
 * о поездке только открыв вкладку, а по просьбе от 07.12 нужно уведомление
 * сразу при создании.
 */
export function cardK17(trip: TripCardData): unknown {
  return buildCard({
    title: `Новая заявка: ${label(trip)}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Автор', value: trip.authorName },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
    ],
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}

export function cardK2(trip: TripCardData): unknown {
  return buildCard({
    title: `Вас добавили: ${label(trip)}`,
    subtitle: subline(trip),
    facts: [
      { title: 'Едут', value: travelerNames(trip).join(', ') },
      { title: 'Оформил', value: trip.authorName },
      { title: 'Машина', value: trip.carLabel ?? 'не выбрана' },
      { title: 'Водитель', value: trip.driverLabel ?? 'без водителя' },
      { title: 'Цель', value: trip.purpose },
    ],
    note: `Изменить заявку может ${trip.authorName} или АХО. ${pickupNote(trip)}`,
    actions: [{ kind: 'open', title: 'Открыть', tripId: trip.id }],
  });
}
