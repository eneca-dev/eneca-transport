'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { BUTTON_SECONDARY } from '@/components/controls';
import { useTeamsAuth } from '@/components/TeamsAuth';
import { APP_TIMEZONE } from '@/config/app';
import { readScreen, writeScreen } from '@/lib/screenCache';
import { toMinskDate } from '@/modules/trips/booking';

import { loadCalendarRange } from './actions';
import { capitalize, isWeekend, toLanes } from './spans';

import type {
  CalendarData,
  CalendarRow,
  CalendarSpan,
} from './queries';
import type { SpanKind } from './spans';

/**
 * Э6 «Календарь».
 *
 * Занятость показана полосами: многодневная поездка или ремонт — одна полоса
 * через все свои дни, а не подпись, повторённая в каждой клетке. Цвет говорит,
 * чего ждёт поездка; подробности — в подсказке при наведении и по нажатию.
 *
 * На полосе только номер заявки. В месяце он без решётки: колонка дня
 * рассчитана на четыре цифры, а слово растянуло бы её, и месяц перестал бы
 * влезать на экран.
 *
 * Неделя по умолчанию: АХО смотрит календарь, чтобы понять, что свободно на
 * ближайшие дни.
 */

type Span = 'day' | 'week' | 'month';

const weekdayFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: APP_TIMEZONE,
  weekday: 'short',
});

const dayTitle = new Intl.DateTimeFormat('ru-RU', {
  timeZone: APP_TIMEZONE,
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

const monthTitle = new Intl.DateTimeFormat('ru-RU', {
  timeZone: APP_TIMEZONE,
  month: 'long',
  year: 'numeric',
});

const MARK_CLASS: Record<SpanKind, string> = {
  docs: 'bg-mark-docs text-mark-docs-fg',
  keys: 'bg-mark-keys text-mark-keys-fg',
  trip: 'bg-mark-trip text-mark-trip-fg',
  done: 'bg-mark-done text-mark-done-fg',
  repair: 'bg-mark-repair text-mark-repair-fg',
  away: 'bg-mark-away text-mark-away-fg',
};

const MARK_LABEL: Record<SpanKind, string> = {
  docs: 'ждёт финотдел',
  keys: 'ждёт ключи',
  trip: 'в поездке',
  done: 'завершена',
  repair: 'ремонт',
  away: 'водитель не работает',
};

/** Заливки светлые, и без обводки цветом текста метка теряется на фоне. */
const MARK_OUTLINE = 'inset-ring inset-ring-current/30';

/** Понедельник недели, в которую попадает дата. */
function startOfWeek(date: Date): Date {
  const minskDay = new Date(`${toMinskDate(date)}T12:00:00+03:00`);
  const weekday = minskDay.getUTCDay(); // 0 — воскресенье
  const shift = weekday === 0 ? 6 : weekday - 1;
  return new Date(minskDay.getTime() - shift * 24 * 60 * 60 * 1000);
}

function rangeFor(span: Span, anchor: Date): { since: string; until: string } {
  if (span === 'day') {
    const day = toMinskDate(anchor);
    return { since: day, until: day };
  }

  if (span === 'week') {
    const from = startOfWeek(anchor);
    return {
      since: toMinskDate(from),
      until: toMinskDate(new Date(from.getTime() + 6 * 24 * 60 * 60 * 1000)),
    };
  }

  const month = toMinskDate(anchor).slice(0, 7);
  const first = new Date(`${month}-01T12:00:00+03:00`);
  const nextMonth = new Date(first.getTime());
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const last = new Date(nextMonth.getTime() - 24 * 60 * 60 * 1000);

  return { since: `${month}-01`, until: toMinskDate(last) };
}

interface Hint {
  span: CalendarSpan;
  x: number;
  y: number;
}

interface BarsProps {
  row: CalendarRow;
  dates: string[];
  columns: string;
  /** Месяц: колонки узкие, номер пишется без решётки. */
  compact: boolean;
  /** АХО и рецепция открывают поездку нажатием, остальные видят подсказку. */
  canOpenTrips: boolean;
  onHint: (hint: Hint | null) => void;
}

function Bars({ row, dates, columns, compact, canOpenTrips, onHint }: BarsProps) {
  const router = useRouter();
  const lanes = toLanes(row.spans);
  const height = Math.max(lanes.length, 1);

  const show = (span: CalendarSpan, element: HTMLElement) => {
    const box = element.getBoundingClientRect();
    onHint({ span, x: box.left + box.width / 2, y: box.top });
  };

  return (
    <div
      className="grid gap-y-1 border-t border-line py-1.5"
      style={{ gridTemplateColumns: columns, gridAutoRows: 'minmax(1.375rem, auto)' }}
    >
      {/* Название в одну строку с многоточием: «Volkswagen Polo (белый)» в две
          строки выше строки полос, и нижняя строка уходила под разделитель —
          выглядело как зачёркнутый текст. Полностью название показывает
          подсказка браузера. */}
      <div
        className="sticky left-0 z-10 -my-1.5 flex min-w-0 flex-col justify-center bg-surface px-3"
        style={{ gridColumn: 1, gridRow: `1 / span ${height}` }}
      >
        <span className="truncate text-sm leading-tight font-medium" title={row.title}>
          {row.title}
        </span>
        {row.subtitle && (
          <span
            className="truncate font-mono text-xs leading-tight text-fg-soft"
            title={row.subtitle}
          >
            {row.subtitle}
          </span>
        )}
      </div>

      {/* Подложка дней: линия слева у каждого и затенённые выходные. Отступ
          строки перекрыт отрицательным полем, иначе линия рвалась бы между
          машинами и до числа в шапке её было бы не довести взглядом. */}
      {dates.map((date, index) => (
        <div
          key={date}
          aria-hidden
          className={`-my-1.5 border-l border-line ${isWeekend(date) ? 'bg-surface-soft' : ''}`}
          style={{ gridColumn: index + 2, gridRow: `1 / span ${height}` }}
        />
      ))}

      {lanes.map((lane, laneIndex) =>
        lane.map((span) => {
          const start = dates.indexOf(span.from);
          const length = dates.indexOf(span.to) - start + 1;

          if (start < 0 || length < 1) {
            return null;
          }

          const edges = [
            span.openStart ? 'rounded-l-none' : 'rounded-l-sm',
            span.openEnd ? 'rounded-r-none' : 'rounded-r-sm',
          ].join(' ');

          return (
            <button
              key={span.key}
              type="button"
              className={`mx-px h-full min-w-0 overflow-hidden text-center text-[11px] leading-none font-semibold tracking-tight whitespace-nowrap tabular-nums ${edges} ${MARK_CLASS[span.kind]} ${MARK_OUTLINE} transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-fg focus-visible:outline-none`}
              style={{ gridColumn: `${start + 2} / span ${length}`, gridRow: laneIndex + 1 }}
              aria-label={`${MARK_LABEL[span.kind]}: ${span.title}, ${span.when}`}
              onMouseEnter={(event) => show(span, event.currentTarget)}
              onMouseLeave={() => onHint(null)}
              onFocus={(event) => show(span, event.currentTarget)}
              onBlur={() => onHint(null)}
              onClick={(event) => {
                // Поездка и ремонт переносят на свой экран, как и везде в
                // приложении — не окном поверх календаря. Остальное только
                // показывает подсказку: на телефоне наведения нет, и нажатие
                // единственный способ её увидеть. Чужие заявки открывают
                // только АХО и рецепция; ремонт приходит со ссылкой только АХО.
                if (span.tripId && canOpenTrips) {
                  router.push(`/trips/${span.tripId}`);
                } else if (span.repair) {
                  router.push(`/cars?car=${span.repair.carId}`);
                } else {
                  show(span, event.currentTarget);
                }
              }}
            >
              {span.tripId !== null && (compact ? span.tripId : `#${span.tripId}`)}
            </button>
          );
        }),
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <p className="border-t border-line bg-surface-soft px-3 py-1.5 text-xs font-semibold tracking-wide text-fg-soft uppercase">
      {children}
    </p>
  );
}

export function CalendarScreen() {
  const { employee, getToken } = useTeamsAuth();
  // Только для поведения нажатия: подробности, которых видеть не положено,
  // сервер и так не присылает.
  const canOpenTrips = employee.roles.includes('aho') || employee.roles.includes('reception');

  const [span, setSpan] = useState<Span>('week');
  const [anchor, setAnchor] = useState(() => new Date());
  // Прошлый ответ за тот же период показывается сразу, пока перечитывается
  // свежий: при возврате на вкладку и при листании назад.
  const cacheKey = useCallback(
    (since: string, until: string) => `calendar:${employee.id}:${since}:${until}`,
    [employee.id],
  );
  const [loaded, setData] = useState<CalendarData | null>(null);
  // Последний запрошенный период: ответ за прежний, пришедший позже, не
  // должен подменить показанный.
  const wanted = useRef('');
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<Hint | null>(null);
  const [pending, startTransition] = useTransition();

  const range = rangeFor(span, anchor);
  // Свой период из кэша, пока его нет — прежний показанный.
  const data = readScreen<CalendarData>(cacheKey(range.since, range.until)) ?? loaded;

  const load = useCallback(
    (since: string, until: string) => {
      const key = cacheKey(since, until);
      wanted.current = key;
      startTransition(async () => {
        try {
          const result = await loadCalendarRange(await getToken(), { since, until });
          if (result.success) {
            writeScreen(key, result.data);
          }
          // Ответ за прежний период — ни данных, ни ошибки над текущим.
          if (wanted.current !== key) {
            return;
          }
          if (result.success) {
            setData(result.data);
            setError(null);
          } else {
            setError(result.error);
          }
        } catch {
          if (wanted.current === key) {
            setError('Не удалось связаться с сервером. Попробуйте ещё раз.');
          }
        }
      });
    },
    [getToken, cacheKey],
  );

  useEffect(() => {
    load(range.since, range.until);
  }, [load, range.since, range.until]);

  // Подсказка стоит в координатах окна, поэтому при прокрутке страницы она
  // отрывается от полосы. Проще убрать, чем пересчитывать.
  useEffect(() => {
    if (!hint) {
      return;
    }

    const hide = () => setHint(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);

    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [hint]);

  /** Шаг листания: сутки, неделя или месяц. */
  function step(direction: -1 | 1) {
    const next = new Date(anchor);
    if (span === 'day') {
      next.setDate(next.getDate() + direction);
    } else if (span === 'week') {
      next.setDate(next.getDate() + direction * 7);
    } else {
      next.setMonth(next.getMonth() + direction);
    }
    setAnchor(next);
  }

  const dates = data?.dates ?? [];
  // Колонка имени шире, чем была: «Volkswagen Caravelle (бус)» в 11rem
  // не помещается, а переносить его некуда — строка высотой в полосу.
  const columns = `minmax(11rem, 15rem) repeat(${dates.length}, minmax(1.75rem, 1fr))`;
  const today = toMinskDate(new Date());

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">
          Календарь ·{' '}
          {span === 'day'
            ? dayTitle.format(new Date(`${range.since}T12:00:00+03:00`))
            : monthTitle.format(new Date(`${range.since}T12:00:00+03:00`))}
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={pending}
            aria-label="Назад"
            className={BUTTON_SECONDARY}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setAnchor(new Date())}
            disabled={pending}
            className={BUTTON_SECONDARY}
          >
            Сегодня
          </button>
          <button
            type="button"
            onClick={() => step(1)}
            disabled={pending}
            aria-label="Вперёд"
            className={BUTTON_SECONDARY}
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>

          <span className="ml-2 flex overflow-hidden rounded-md border border-line-strong">
            {(['day', 'week', 'month'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setSpan(option)}
                disabled={pending}
                className={`px-3 py-1.5 text-sm transition-colors ${
                  span === option
                    ? 'bg-brand font-medium text-brand-fg'
                    : 'bg-surface text-fg-soft hover:bg-surface-soft'
                }`}
              >
                {option === 'day' ? 'День' : option === 'week' ? 'Неделя' : 'Месяц'}
              </button>
            ))}
          </span>
        </div>
      </div>

      {error && (
        <p className="mb-4 rounded-md border border-bad-line bg-bad px-4 py-3 text-sm text-bad-fg">
          {error}
        </p>
      )}

      {data === null && !error && <p className="text-sm text-fg-soft">Загрузка…</p>}

      {data && span !== 'day' && (
        <>
          {/* Прокручивается вбок: месяц в 31 колонку на узкий экран не влезет,
              а сжимать колонки до нечитаемых — хуже прокрутки. */}
          <div
            className="overflow-x-auto rounded-lg border border-line bg-surface"
            onScroll={() => setHint(null)}
          >
            <div className="min-w-max">
              <div className="grid" style={{ gridTemplateColumns: columns }}>
                <div className="sticky left-0 z-10 bg-surface px-3 py-2 text-xs font-semibold text-fg-soft">
                  Машина, водитель
                </div>
                {dates.map((date) => {
                  const day = new Date(`${date}T12:00:00+03:00`);
                  const isToday = date === today;

                  return (
                    <div
                      key={date}
                      className={`border-l border-line py-2 text-center text-xs whitespace-nowrap ${
                        isToday
                          ? 'font-semibold text-brand-text'
                          : isWeekend(date)
                            ? 'bg-surface-soft text-fg-soft'
                            : 'text-fg-soft'
                      }`}
                    >
                      <span className="block">{weekdayFormat.format(day)}</span>
                      <span className="block tabular-nums">{date.slice(8)}</span>
                    </div>
                  );
                })}
              </div>

              <SectionTitle>Машины</SectionTitle>
              {data.cars.length === 0 ? (
                <p className="px-3 py-3 text-sm text-fg-soft">В справочнике нет машин.</p>
              ) : (
                data.cars.map((row) => (
                  <Bars
                    key={row.id}
                    row={row}
                    dates={dates}
                    columns={columns}
                    compact={span === 'month'}
                    canOpenTrips={canOpenTrips}
                    onHint={setHint}
                  />
                ))
              )}

              <SectionTitle>Водители</SectionTitle>
              {data.drivers.length === 0 ? (
                <p className="px-3 py-3 text-sm text-fg-soft">В справочнике нет водителей.</p>
              ) : (
                data.drivers.map((row) => (
                  <Bars
                    key={row.id}
                    row={row}
                    dates={dates}
                    columns={columns}
                    compact={span === 'month'}
                    canOpenTrips={canOpenTrips}
                    onHint={setHint}
                  />
                ))
              )}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-soft">
            {(Object.keys(MARK_LABEL) as SpanKind[]).map((kind) => (
              <span key={kind} className="inline-flex items-center gap-1.5">
                <span className={`inline-block size-3 rounded-sm ${MARK_CLASS[kind]} ${MARK_OUTLINE}`} aria-hidden />
                {MARK_LABEL[kind]}
              </span>
            ))}
            <span>
              {canOpenTrips
                ? 'Наведите на полосу — покажу подробности. Поездка открывается нажатием.'
                : 'Наведите или нажмите на полосу — покажу, кто забронировал.'}
            </span>
          </div>
        </>
      )}

      {data && span === 'day' && <DayList data={data} canOpenTrips={canOpenTrips} />}

      {hint && <HintBox hint={hint} />}
    </section>
  );
}

/**
 * День — списком, а не сеткой.
 *
 * Сетка в одну колонку выродилась бы в столбик цветных квадратов без единой
 * подписи: подробности в ней живут в подсказке при наведении, а наводить
 * некуда. В списке всё написано сразу — время, маршрут, водитель.
 *
 * Пустые строки пропускаются: смысл дня в том, что занято, а свободные машины
 * считаются взглядом по тому, чего в списке нет.
 */
interface DayListProps {
  data: CalendarData;
  canOpenTrips: boolean;
}

function DayList({ data, canOpenTrips }: DayListProps) {
  const router = useRouter();
  const rows = [...data.cars, ...data.drivers].filter((row) => row.spans.length > 0);

  if (rows.length === 0) {
    return (
      <p className="rounded-lg border border-line bg-surface px-4 py-3 text-sm text-fg-soft">
        В этот день ничего не запланировано.
      </p>
    );
  }

  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
      {rows.map((row) => (
        <li key={`${row.id}-${row.title}`} className="px-4 py-3">
          <p className="text-sm font-medium">
            {row.title}
            {row.subtitle && <span className="ml-2 text-fg-soft">{row.subtitle}</span>}
          </p>

          <ul className="mt-1 space-y-1">
            {row.spans.map((span) => (
              <li key={span.key}>
                <button
                  type="button"
                  disabled={!(span.tripId !== null && canOpenTrips) && span.repair === null}
                  onClick={() => {
                    if (span.tripId !== null && canOpenTrips) {
                      router.push(`/trips/${span.tripId}`);
                    } else if (span.repair) {
                      router.push(`/cars?car=${span.repair.carId}`);
                    }
                  }}
                  className="flex w-full items-start gap-2 rounded-md px-1 py-1 text-left text-sm enabled:hover:bg-surface-soft"
                >
                  <span
                    className={`mt-1 inline-block size-3 shrink-0 rounded-sm ${MARK_CLASS[span.kind]} ${MARK_OUTLINE}`}
                    aria-hidden
                  />
                  <span className="min-w-0">
                    <span className="block">{span.title}</span>
                    <span className="block text-fg-soft">
                      {span.tripId !== null && `${MARK_LABEL[span.kind]} · `}
                      {span.when}
                      {span.detail && ` · ${span.detail}`}
                    </span>
                    {span.author && (
                      <span className="block text-fg-soft">Забронировал(а): {span.author}</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/**
 * Подсказка о полосе.
 *
 * Стоит в координатах окна, а не внутри таблицы: таблица прокручивается вбок,
 * и подсказку внутри неё обрезало бы по краю.
 */
function HintBox({ hint }: { hint: Hint }) {
  const { span } = hint;
  const margin = 140;
  const x = Math.min(Math.max(hint.x, margin), window.innerWidth - margin);

  return (
    <div
      role="tooltip"
      className="pointer-events-none fixed z-50 w-max max-w-64 -translate-x-1/2 -translate-y-full rounded-md border border-line-strong bg-surface px-3 py-2 text-xs shadow-lg"
      style={{ left: x, top: hint.y - 8 }}
    >
      <p className="flex items-center gap-1.5 font-medium">
        <span className={`inline-block size-3 shrink-0 rounded-sm ${MARK_CLASS[span.kind]} ${MARK_OUTLINE}`} aria-hidden />
        {span.title}
      </p>
      {span.tripId !== null && <p className="mt-0.5">{capitalize(MARK_LABEL[span.kind])}</p>}
      <p className="mt-0.5 text-fg-soft">{span.when}</p>
      {span.detail && <p className="mt-0.5 text-fg-soft">{span.detail}</p>}
      {span.author && <p className="mt-0.5">Забронировал(а): {span.author}</p>}
    </div>
  );
}
