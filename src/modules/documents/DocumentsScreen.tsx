'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, useTransition } from 'react';

import { BADGE, BADGE_DOT, BUTTON_PRIMARY_SM, BUTTON_SECONDARY } from '@/components/controls';
import { useNavCounts } from '@/components/NavCounts';
import { useTeamsAuth } from '@/components/TeamsAuth';
import { formatPeriod } from '@/lib/datetime';
import { readScreen, writeScreen } from '@/lib/screenCache';
import { tripLabelFrom } from '@/modules/trips/tripLabel';

import { loadDocumentQueue, markDocsReady } from './actions';

import type { DocumentQueueItem } from './queries';

/** Э5 «Очередь документов». Ведёт финотдел, видит и АХО. */
export function DocumentsScreen({ requestedTrip }: { requestedTrip: number | null }) {
  const { employee, getToken } = useTeamsAuth();
  const { refresh } = useNavCounts();

  // Прошлая очередь показывается сразу, пока перечитывается свежая.
  const cacheKey = `documents:${employee.id}`;
  const [queue, setQueue] = useState<DocumentQueueItem[] | null>(() =>
    readScreen<DocumentQueueItem[]>(cacheKey),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = useCallback(
    (
      action: (token: string) => Promise<Awaited<ReturnType<typeof loadDocumentQueue>>>,
      /** Это действие, а не чтение: после него метки надо пересчитать сразу. */
      mutating = false,
    ) => {
      startTransition(async () => {
        try {
          const result = await action(await getToken());
          if (result.success) {
            setQueue(result.data);
            writeScreen(cacheKey, result.data);
            setError(null);
            if (mutating) {
              refresh();
            }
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
    run((token) => loadDocumentQueue(token));
  }, [run]);

  useEffect(() => {
    if (requestedTrip !== null && queue) {
      document.getElementById(`documents-trip-${requestedTrip}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [queue, requestedTrip]);

  return (
    <section>
      <h1 className="mb-4 text-lg font-semibold">Очередь документов</h1>

      {error && (
        <p className="mb-4 rounded-md border border-bad-line bg-bad px-4 py-3 text-sm text-bad-fg">
          {error}
        </p>
      )}

      {queue === null && !error && <p className="text-sm text-fg-soft">Загрузка…</p>}

      {queue?.length === 0 && (
        <p className="rounded-lg border border-dashed border-line-strong p-6 text-center text-sm text-fg-soft">
          Очередь пуста — по всем заявкам документы готовы.
        </p>
      )}

      {queue && queue.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {queue.map((trip) => (
            <li id={`documents-trip-${trip.id}`} key={trip.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {tripLabelFrom(trip.id, trip.startsAt, trip.endsAt)}
                  </span>
                  <span className="text-sm">{trip.route}</span>
                  {/* Повторная проверка выделяется: прежний комплект уже не годится. */}
                  {trip.recheck && (
                    <span className={`${BADGE} bg-warn text-warn-fg`}>
                      <span className={BADGE_DOT} aria-hidden />
                      изменена — проверить заново
                    </span>
                  )}
                </div>

                {/* Перечень изменений первым: без него финотдел сравнивает с
                    тем, что помнит. Требование спецификации к Э5. */}
                {trip.changes.length > 0 && (
                  <ul className="mt-1 list-inside list-disc text-sm text-warn-fg">
                    {trip.changes.map((change) => (
                      <li key={change}>{change}</li>
                    ))}
                  </ul>
                )}

                {/* Договор и цель — то, с чем финотдел работает, поэтому
                    крупнее остального. */}
                <p className="mt-1 text-sm">
                  Договор <span className="font-medium">{trip.contract}</span> · {trip.purpose}
                </p>

                <p className="mt-0.5 text-sm text-fg-soft">
                  {formatPeriod(new Date(trip.startsAt), new Date(trip.endsAt))} ·{' '}
                  {trip.authorTravels
                    ? [trip.authorName, ...trip.participantNames].join(', ')
                    : `едут: ${trip.participantNames.join(', ')} · оформил ${trip.authorName}`}
                </p>
                <p className="mt-0.5 text-sm text-fg-soft">
                  {trip.carLabel ?? 'машина не выбрана'} ·{' '}
                  {trip.driverName ? `вод. ${trip.driverName}` : 'без водителя'}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => run((token) => markDocsReady(token, trip.id, trip.docsRevision), true)}
                  disabled={pending}
                  className={BUTTON_PRIMARY_SM}
                >
                  Документы готовы
                </button>
                <Link href={`/trips/${trip.id}`} className={BUTTON_SECONDARY}>
                  Открыть
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
