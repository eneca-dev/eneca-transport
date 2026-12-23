'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import {
  BADGE,
  BADGE_DOT,
  BUTTON_GHOST,
  BUTTON_PRIMARY_SM,
  BUTTON_SECONDARY,
  FIELD,
} from '@/components/controls';
import { useNavCounts } from '@/components/NavCounts';
import { useTeamsAuth } from '@/components/TeamsAuth';
import { APP_TIMEZONE, DRIVER_TELEGRAM_ENABLED } from '@/config/app';
import { formatMoment, formatTime } from '@/lib/datetime';
import { readScreen, writeScreen } from '@/lib/screenCache';
import { ReturnForm } from '@/modules/trips/ReturnForm';
import { toMinskDate } from '@/modules/trips/booking';
import { tripLabelFrom } from '@/modules/trips/tripLabel';

import {
  acceptTripKeys,
  acceptTripWithReturn,
  issueKeys,
  loadReceptionDay,
  undoKeyIssue,
  undoKeyReturn,
} from './actions';
import { ConfirmBar } from './ConfirmBar';

import type { ReactNode } from 'react';
import type { ReturnFormInput } from '@/modules/trips/actions';
import type { ReceptionDay, ReceptionTrip } from './queries';

/**
 * Э4 «Рецепция: сегодня» — просроченные, досрочный возврат, выдача, возврат.
 *
 * Просроченные и досрочные стоят первыми: в обоих случаях машина уже у
 * рецепции, и ключи надо принять сейчас. Выдачи и плановые возвраты идут по
 * расписанию дня, поэтому ниже. Пустые блоки просроченных и досрочных не
 * рисуются вовсе: пустая строка наверху отодвигает вниз то, с чем рецепция
 * работает каждый день.
 *
 * Ниже — «В пути, вернутся позже» и «Приняты сегодня» (решение 10.12): ключи, выданные
 * не по той заявке, и приём не у той поездки рецепция отменяет сама. Без
 * этого из ошибки не было выхода: поездку в пути нельзя ни перенести, ни
 * отменить, а следующую выдачу машины блокирует ошибочная.
 *
 * Стрелками листаются другие дни — чтобы видеть, что будет завтра, а не только
 * сегодняшнюю очередь. Другой день показывается без кнопок: выдать и принять
 * ключи можно только сейчас, машина стоит у рецепции в настоящем времени.
 *
 * «Выдать» недоступно без готовых документов, «Принять» — без показания
 * одометра: оба запрета идут из инвариантов требований, а не из удобства
 * экрана. Показание поездки с водителем вносит сама рецепция — в форме,
 * которая открывается по «Принять».
 */

const weekday = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long',
  day: '2-digit',
  month: '2-digit',
  timeZone: APP_TIMEZONE,
});

/** Полдень, чтобы разбор даты не уехал через сутки. */
function dayStart(day: string): Date {
  return new Date(`${day}T12:00:00+03:00`);
}

function shiftDay(day: string, days: number): string {
  return toMinskDate(new Date(dayStart(day).getTime() + days * 24 * 60 * 60 * 1000));
}

function label(trip: { id: number; startsAt: string; endsAt: string }): string {
  return tripLabelFrom(trip.id, trip.startsAt, trip.endsAt);
}

interface SectionProps {
  title: string;
  empty: string;
  children: ReactNode;
  count: number;
  /** Пустой блок не рисовать вовсе: так делают просроченные и досрочные. */
  hideWhenEmpty?: boolean;
}

function Section({ title, empty, count, children, hideWhenEmpty }: SectionProps) {
  if (count === 0 && hideWhenEmpty) {
    return null;
  }

  return (
    <section className="mt-6 first:mt-0">
      <h2 className="mb-2 text-xs font-semibold tracking-wide text-fg-soft uppercase">{title}</h2>
      {count === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong p-4 text-center text-sm text-fg-soft">
          {empty}
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {children}
        </ul>
      )}
    </section>
  );
}

function people(trip: ReceptionTrip): string {
  const driver = trip.needsDriver
    ? trip.driverName
      ? `вод. ${trip.driverName}`
      : 'водитель не назначен'
    : 'без водителя';
  return `${trip.authorName} / ${driver}`;
}

/** Кто даёт показание: водитель (с телефоном — звонить сразу) или автор. */
function odometerFrom(trip: ReceptionTrip): string {
  if (trip.needsDriver && trip.driverName) {
    // Телефонов сотрудников в приложении нет, поэтому у автора его не будет.
    return trip.driverPhone ? `${trip.driverName}, ${trip.driverPhone}` : trip.driverName;
  }
  return trip.authorName;
}

/**
 * Данные возврата этой поездки вносит рецепция (решение 10.12): за рулём был
 * водитель, а водители Telegram не используют.
 */
function receptionEnters(trip: ReceptionTrip): boolean {
  return !DRIVER_TELEGRAM_ENABLED && trip.needsDriver && trip.odometerEndKm === null;
}

/** Строка про одометр: что внесено и кем — или от кого его ждать. */
function odometerText(trip: ReceptionTrip): string {
  if (trip.odometerEndKm !== null) {
    const km = `одометр ${trip.odometerEndKm.toLocaleString('ru-RU')} км`;
    return trip.returnEnteredBy ? `${km} · внесено: ${trip.returnEnteredBy}` : km;
  }
  if (receptionEnters(trip)) {
    return `данные возврата вносите при приёме — ${odometerFrom(trip)}`;
  }
  return `одометр ждём от ${odometerFrom(trip)}`;
}

/**
 * Почему «Выдать» сейчас не нажать. `null` — нажать можно.
 *
 * Две причины, и обе называются до нажатия: документы и десять минут на
 * осмотр машины после прошлого возврата.
 */
function issueBlocker(trip: ReceptionTrip, now: Date): string | null {
  if (!trip.docsReady) {
    return trip.docsRecheckRequired
      ? 'Документы на повторной проверке у финотдела'
      : 'Сначала финотдел готовит документы';
  }

  if (trip.issueFreeFrom && new Date(trip.issueFreeFrom) > now) {
    return `Машину только что приняли. Выдать можно с ${formatTime(new Date(trip.issueFreeFrom))} — десять минут на приём и осмотр`;
  }

  return null;
}

/** Состояние поездки на другой день: вместо кнопки, которой там нет. */
function planLabel(trip: ReceptionTrip): string {
  if (trip.status === 'closed') {
    return 'закрыта';
  }
  if (trip.status === 'in_trip') {
    return trip.odometerEndKm === null ? 'в пути' : 'одометр передан';
  }
  if (!trip.needsDocuments) {
    return 'по Минску, без документов';
  }
  if (trip.docsReady) {
    return 'документы готовы';
  }
  return trip.docsRecheckRequired ? 'документы на повторной проверке' : 'документы не готовы';
}

interface RowProps {
  trip: ReceptionTrip;
  /** Время слева: выезд или возврат. */
  time?: string;
  /** Строка под основной: одометр, просрочка, документы. */
  detail: ReactNode;
  /** Кнопки действия. На другой день их нет. */
  action?: ReactNode;
  /** Форма или вопрос под строкой во всю ширину. */
  below?: ReactNode;
}

function Row({ trip, time, detail, action, below }: RowProps) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      {time && <span className="font-mono text-sm">{time}</span>}
      <div className="min-w-0 flex-1">
        <p>
          <span className="font-medium">{label(trip)}</span>{' '}
          <span className="text-sm">{trip.carLabel ?? '—'}</span>{' '}
          <span className="text-sm text-fg-soft">{people(trip)}</span>
        </p>
        {detail}
      </div>
      <div className="flex flex-wrap gap-2">
        {action}
        <Link href={`/trips/${trip.id}`} className={BUTTON_SECONDARY}>
          Открыть
        </Link>
      </div>
      {below && <div className="basis-full">{below}</div>}
    </li>
  );
}

/**
 * Что открыто под строкой. `place` — блок экрана: одна поездка бывает в двух
 * блоках сразу (возврат сегодня и выдана сегодня), а форма нужна одна.
 */
interface OpenPanel {
  kind: 'return' | 'issue' | 'undoIssue' | 'undoClose';
  tripId: number;
  place: string;
}

export function ReceptionScreen() {
  const { employee, getToken } = useTeamsAuth();
  const { refresh } = useNavCounts();

  // Так же, как период по умолчанию в Э7: дата считается при первой отрисовке.
  // Если вкладку не закрывать до полуночи, сегодняшним останется прежний день —
  // но сервер в ответе скажет `isToday: false`, и кнопки действий исчезнут,
  // а не станут относиться к другому дню.
  const [today] = useState(() => toMinskDate(new Date()));
  const [day, setDay] = useState(today);
  // Прошлый ответ за тот же день показывается сразу, пока перечитывается
  // свежий. Кнопки на это время заблокированы (`pending`), так что нажать по
  // устаревшему списку нельзя.
  const cacheKey = useCallback(
    (shown: string) => `reception:${employee.id}:${shown}`,
    [employee.id],
  );
  const [loaded, setData] = useState<ReceptionDay | null>(null);
  const shownDay = useRef(day);
  // Свой день из кэша, пока его нет — прежний показанный.
  const data = readScreen<ReceptionDay>(cacheKey(day)) ?? loaded;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [panel, setPanel] = useState<OpenPanel | null>(null);

  // Часы для десятиминутного осмотра: без них кнопка «Выдать» осталась бы
  // серой до перезагрузки страницы, хотя время уже вышло. Полминуты хватает:
  // человек стоит у стойки, а не следит за секундами.
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const run = useCallback(
    (
      action: (token: string) => Promise<Awaited<ReturnType<typeof loadReceptionDay>>>,
      /** Это действие, а не чтение: после него метки надо пересчитать сразу. */
      mutating = false,
      onSuccess?: () => void,
    ) => {
      startTransition(async () => {
        try {
          const result = await action(await getToken());
          if (result.success) {
            writeScreen(cacheKey(result.data.day), result.data);
            // Действие выполнено, даже если день уже перелистнули: метки
            // пересчитываются и панель закрывается в любом случае.
            if (mutating) {
              refresh();
            }
            onSuccess?.();
            // Ответ за прежний день, пришедший после переключения, не должен
            // подменить выбранный — он только остаётся в кэше.
            if (result.data.day !== shownDay.current) {
              return;
            }
            setData(result.data);
            setError(null);
          } else {
            setError(result.error);
          }
        } catch {
          setError('Не удалось связаться с сервером. Попробуйте ещё раз.');
        }
      });
    },
    [getToken, refresh, cacheKey],
  );

  useEffect(() => {
    shownDay.current = day;
    run((token) => loadReceptionDay(token, day));
  }, [run, day]);

  // Кнопки показываются только на сегодняшнем дне, и только когда данные
  // действительно сегодняшние: иначе нажатие относилось бы к другому дню.
  // И только по свежему ответу сервера, а не по прошлому из кэша.
  const live =
    data !== null && data.isToday && day === today && loaded !== null && loaded.day === day;

  const isOpen = (kind: OpenPanel['kind'], trip: ReceptionTrip, place: string) =>
    panel !== null && panel.kind === kind && panel.tripId === trip.id && panel.place === place;

  const open = (kind: OpenPanel['kind'], trip: ReceptionTrip, place: string) => {
    setError(null);
    setPanel({ kind, tripId: trip.id, place });
  };

  const close = () => setPanel(null);

  function issue(trip: ReceptionTrip) {
    run((token) => issueKeys(token, trip.id), true, close);
  }

  const acceptButton = (trip: ReceptionTrip, place: string): ReactNode => {
    // Поездка с водителем: «Принять» открывает форму данных возврата.
    if (receptionEnters(trip)) {
      return (
        <button
          type="button"
          onClick={() => open('return', trip, place)}
          disabled={pending || isOpen('return', trip, place)}
          className={BUTTON_PRIMARY_SM}
        >
          Принять
        </button>
      );
    }

    return (
      <button
        type="button"
        onClick={() => run((token) => acceptTripKeys(token, trip.id), true)}
        disabled={pending || trip.odometerEndKm === null}
        className={BUTTON_PRIMARY_SM}
        title={trip.odometerEndKm === null ? 'Сначала нужно показание одометра' : undefined}
      >
        Принять
      </button>
    );
  };

  const undoIssueButton = (trip: ReceptionTrip, place: string): ReactNode => (
    <button
      type="button"
      onClick={() => open('undoIssue', trip, place)}
      disabled={pending}
      className={BUTTON_GHOST}
    >
      Отменить выдачу
    </button>
  );

  /** Ключи у рецепции на руках: принять или отменить выдачу. */
  const inTripActions = (trip: ReceptionTrip, place: string): ReactNode =>
    live ? (
      <>
        {acceptButton(trip, place)}
        {undoIssueButton(trip, place)}
      </>
    ) : undefined;

  /** Форма или вопрос под строкой поездки в пути. */
  const inTripBelow = (trip: ReceptionTrip, place: string): ReactNode => {
    if (isOpen('return', trip, place)) {
      return (
        <div className="mt-2">
          <ReturnForm
            odometerStartKm={trip.odometerStartKm}
            needsDocuments={trip.needsDocuments}
            keysIssuedAt={trip.keysIssuedAt}
            pending={pending}
            labels={{
              title: `Данные возврата · ${odometerFrom(trip)}`,
              submit: 'Принять ключи',
              hint:
                'Данные вносит один человек: после сохранения их видят все, а исправить до ' +
                'приёма может только тот, кто вносил. Поездка закроется этим же нажатием.',
            }}
            onSubmit={(input: ReturnFormInput) =>
              run((token) => acceptTripWithReturn(token, trip.id, input), true, close)
            }
            onCancel={close}
          />
        </div>
      );
    }

    if (isOpen('undoIssue', trip, place)) {
      return (
        <ConfirmBar
          text={
            `Отменить выдачу ключей по ${label(trip)}? Заявка вернётся в состояние до выдачи` +
            (trip.odometerEndKm !== null ? ', внесённые данные возврата сотрутся.' : '.')
          }
          confirmLabel="Отменить выдачу"
          pending={pending}
          onConfirm={() => run((token) => undoKeyIssue(token, trip.id), true, close)}
          onCancel={close}
        />
      );
    }

    return null;
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-lg font-semibold">
          Рецепция · {weekday.format(dayStart(day))}
          {day === today && ' · сегодня'}
        </h1>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDay(shiftDay(day, -1))}
            disabled={pending}
            className={BUTTON_SECONDARY}
            aria-label="Предыдущий день"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <input
            type="date"
            value={day}
            onChange={(event) => event.target.value && setDay(event.target.value)}
            disabled={pending}
            className={`${FIELD} w-auto`}
            aria-label="Какой день показать"
          />
          <button
            type="button"
            onClick={() => setDay(shiftDay(day, 1))}
            disabled={pending}
            className={BUTTON_SECONDARY}
            aria-label="Следующий день"
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
          {day !== today && (
            <button
              type="button"
              onClick={() => setDay(today)}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              Сегодня
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="mb-4 rounded-md border border-bad-line bg-bad px-4 py-3 text-sm text-bad-fg">
          {error}
        </p>
      )}

      {data === null && !error && <p className="text-sm text-fg-soft">Загрузка…</p>}

      {data && (
        <>
          {!live && (
            <p className="mb-4 rounded-md border border-line-strong bg-surface-soft px-4 py-3 text-sm text-fg-soft">
              Другой день показан для просмотра. Выдать и принять ключи можно только сегодня.
            </p>
          )}

          {/* Просроченные требуют действий, поэтому идут первыми. */}
          <Section title="Просроченные" empty="" count={data.overdue.length} hideWhenEmpty>
            {data.overdue.map((trip) => (
              <Row
                key={trip.id}
                trip={trip}
                detail={
                  <p className="mt-0.5 text-sm text-bad-fg">
                    Возврат был {formatMoment(new Date(trip.endsAt))} · ключи не сданы
                    {/* Почему «Принять» неактивна — строкой: подсказка при
                        наведении в Teams не видна. */}
                    <span className="text-fg-soft"> · {odometerText(trip)}</span>
                  </p>
                }
                action={inTripActions(trip, 'overdue')}
                below={inTripBelow(trip, 'overdue')}
              />
            ))}
          </Section>

          {/* Машину привезли раньше планового дня: ждать этого дня не нужно. */}
          <Section title="Досрочный возврат" empty="" count={data.early.length} hideWhenEmpty>
            {data.early.map((trip) => (
              <Row
                key={trip.id}
                trip={trip}
                detail={
                  <p className="mt-0.5 text-sm">
                    <span className="text-fg-soft">
                      Плановый возврат {formatMoment(new Date(trip.endsAt))} ·{' '}
                    </span>
                    <span className="text-ok-fg">{odometerText(trip)}</span>
                  </p>
                }
                action={inTripActions(trip, 'early')}
                below={inTripBelow(trip, 'early')}
              />
            ))}
          </Section>

          <Section
            title="Выдача"
            empty={live ? 'На сегодня выдач нет.' : 'Выездов в этот день нет.'}
            count={data.issues.length}
          >
            {data.issues.map((trip) => (
              <Row
                key={trip.id}
                trip={trip}
                time={formatTime(new Date(trip.startsAt))}
                detail={
                  <p className="mt-0.5 text-sm">
                    {!live ? (
                      <span className="text-fg-soft">{planLabel(trip)}</span>
                    ) : trip.docsReady && trip.issueFreeFrom && new Date(trip.issueFreeFrom) > now ? (
                      <span className={`${BADGE} bg-warn text-warn-fg`}>
                        <span className={BADGE_DOT} aria-hidden />
                        осмотр машины — выдать можно с{' '}
                        {formatTime(new Date(trip.issueFreeFrom))}
                      </span>
                    ) : !trip.needsDocuments ? (
                      <span className="text-fg-soft">По Минску, без документов</span>
                    ) : trip.docsReady ? (
                      <span className="text-fg-soft">Документы: готовы</span>
                    ) : (
                      <span className={`${BADGE} bg-warn text-warn-fg`}>
                        <span className={BADGE_DOT} aria-hidden />
                        {trip.docsRecheckRequired
                          ? 'документы на повторной проверке'
                          : 'документы не готовы'}
                      </span>
                    )}
                  </p>
                }
                action={
                  live ? (
                    <button
                      type="button"
                      // Есть более ранняя заявка на эту машину — сначала
                      // спросить: ключи часто берут не по той.
                      onClick={() =>
                        trip.earlierTrip ? open('issue', trip, 'issues') : issue(trip)
                      }
                      disabled={
                        pending || issueBlocker(trip, now) !== null || isOpen('issue', trip, 'issues')
                      }
                      className={BUTTON_PRIMARY_SM}
                      // Причина недоступности названа до нажатия: отказ после
                      // нажатия человек принимает за поломку.
                      title={issueBlocker(trip, now) ?? undefined}
                    >
                      Выдать
                    </button>
                  ) : undefined
                }
                below={
                  trip.earlierTrip && isOpen('issue', trip, 'issues') ? (
                    <ConfirmBar
                      text={
                        `По плану раньше на эту машину заявка ${label(trip.earlierTrip)}, ` +
                        `выезд ${formatMoment(new Date(trip.earlierTrip.startsAt))}. ` +
                        `Выдать ключи по ${label(trip)}?`
                      }
                      confirmLabel="Выдать по этой заявке"
                      pending={pending}
                      onConfirm={() => issue(trip)}
                      onCancel={close}
                    />
                  ) : null
                }
              />
            ))}
          </Section>

          <Section
            title={live ? 'Возврат сегодня' : 'Возврат'}
            empty={live ? 'На сегодня возвратов нет.' : 'Возвратов в этот день нет.'}
            count={data.returns.length}
          >
            {data.returns.map((trip) => (
              <Row
                key={trip.id}
                trip={trip}
                time={formatTime(new Date(trip.endsAt))}
                detail={
                  <p className="mt-0.5 text-sm text-fg-soft">
                    {live ? odometerText(trip) : planLabel(trip)}
                  </p>
                }
                action={inTripActions(trip, 'returns')}
                below={inTripBelow(trip, 'returns')}
              />
            ))}
          </Section>

          {/* Остальные поездки в пути: вернутся позже сегодняшнего дня. Без
              этого блока их не видно нигде — ни выдачу по ошибке не отменить,
              ни досрочный возврат с водителем не принять. */}
          {live && (
            <Section title="В пути, вернутся позже" empty="" count={data.later.length} hideWhenEmpty>
              {data.later.map((trip) => (
                <Row
                  key={trip.id}
                  trip={trip}
                  detail={
                    <p className="mt-0.5 text-sm text-fg-soft">
                      {trip.keysIssuedAt && `Выдано ${formatMoment(new Date(trip.keysIssuedAt))} · `}
                      вернуть {formatMoment(new Date(trip.endsAt))}
                    </p>
                  }
                  action={inTripActions(trip, 'later')}
                  below={inTripBelow(trip, 'later')}
                />
              ))}
            </Section>
          )}

          {live && (
            <Section
              title="Приняты сегодня"
              empty=""
              count={data.acceptedToday.length}
              hideWhenEmpty
            >
              {data.acceptedToday.map((trip) => (
                <Row
                  key={trip.id}
                  trip={trip}
                  time={trip.keysReturnedAt ? formatTime(new Date(trip.keysReturnedAt)) : undefined}
                  detail={<p className="mt-0.5 text-sm text-fg-soft">{odometerText(trip)}</p>}
                  action={
                    <button
                      type="button"
                      onClick={() => open('undoClose', trip, 'acceptedToday')}
                      disabled={pending}
                      className={BUTTON_GHOST}
                    >
                      Отменить приём
                    </button>
                  }
                  below={
                    isOpen('undoClose', trip, 'acceptedToday') ? (
                      <ConfirmBar
                        text={
                          `Отменить приём ключей по ${label(trip)}? Поездка снова будет в пути, ` +
                          'одометр машины вернётся к значению до неё. Внесённые данные возврата ' +
                          'сохранятся.'
                        }
                        confirmLabel="Отменить приём"
                        pending={pending}
                        onConfirm={() => run((token) => undoKeyReturn(token, trip.id), true, close)}
                        onCancel={close}
                      />
                    ) : null
                  }
                />
              ))}
            </Section>
          )}

          {/* «Не выехали» внизу и серым: за ключами не пришли, работа на
              сегодня этим не становится, но и теряться такие заявки не должны. */}
          <Section title="Не выехали" empty="" count={data.stale.length} hideWhenEmpty>
            {data.stale.map((trip) => (
              <Row
                key={trip.id}
                trip={trip}
                detail={
                  <p className="mt-0.5 text-sm text-fg-soft">
                    Выезд был {formatMoment(new Date(trip.startsAt))} · за ключами не пришли
                  </p>
                }
              />
            ))}
          </Section>

          {live && data.stale.length > 0 && (
            <p className="mt-2 text-xs text-fg-soft">
              Если поездка не состоялась, её стоит отменить в заявке: иначе она останется в истории
              незакрытой, а машина — числиться занятой на то время.
            </p>
          )}

          {live && (
            <p className="mt-6 text-xs text-fg-soft">
              {DRIVER_TELEGRAM_ENABLED
                ? '«Принять» становится доступным, когда автор или водитель передал показание одометра. '
                : 'Поездка с водителем: «Принять» открывает форму — одометр, состояние и заправку ' +
                  'узнайте у водителя. Поездка без водителя: показание вносит автор, после этого ' +
                  '«Принять» становится доступным. '}
              Машину, привезённую раньше планового дня, принимайте из блока «Досрочный возврат» —
              ждать этого дня не нужно. Просроченная поездка принимается тоже: другая бронь на эту
              машину не мешает. Выдать её следующему можно через десять минут после приёма.
              Ошибочную выдачу отменяйте кнопкой у поездки, ошибочный приём — в блоке «Приняты сегодня».
            </p>
          )}
        </>
      )}
    </div>
  );
}
