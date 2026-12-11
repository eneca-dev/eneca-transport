'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';

import { BUTTON_GHOST, BUTTON_PRIMARY, FIELD } from '@/components/controls';
import { useTeamsAuth } from '@/components/TeamsAuth';
import { formatPeriod } from '@/lib/datetime';
import { toMinskDate } from '@/modules/trips/booking';
import { tripLabelFrom } from '@/modules/trips/tripLabel';

import { loadRepairImpact } from './actions';

import type { FormEvent } from 'react';
import type { AffectedTrip } from '@/modules/trips/affectedBookings';
import type { RepairInput } from './actions';
import type { Car, CarRepair } from './queries';

interface RepairFormProps {
  car: Pick<Car, 'id' | 'model' | 'plate'>;
  /** Есть — меняется срок этого ремонта, нет — открывается новый. */
  repair?: CarRepair;
  pending: boolean;
  onSubmit: (input: RepairInput) => void;
  onCancel: () => void;
}

function today(): string {
  return toMinskDate(new Date());
}

/**
 * Отправить машину в ремонт (Э8).
 *
 * Срок бывает известен и неизвестен, поэтому окончание выбирается переключа-
 * телем, а не пустым полем даты: пустое поле читается как «забыл заполнить».
 *
 * Поездки на эти даты показываются до сохранения. Снимать брони приложение не
 * имеет права — это решение человека, — но принимать его вслепую нельзя.
 *
 * Свой ввод, а не window.prompt: Teams браузерные диалоги не показывает.
 */
export function RepairForm({ car, repair, pending, onSubmit, onCancel }: RepairFormProps) {
  const { getToken } = useTeamsAuth();

  const [since, setSince] = useState(repair?.since ?? today());
  const [known, setKnown] = useState(repair ? repair.until !== null : false);
  const [until, setUntil] = useState(repair?.until ?? today());
  const [note, setNote] = useState(repair?.note ?? '');

  // У начавшегося ремонта начало уже в прошлом — его не переписывают.
  const started = repair !== undefined && repair.since <= today();

  const [affected, setAffected] = useState<AffectedTrip[] | null>(null);
  const [checking, startCheck] = useTransition();

  const end = known ? until : null;

  const check = useCallback(() => {
    startCheck(async () => {
      try {
        const result = await loadRepairImpact(await getToken(), car.id, since, end);
        setAffected(result.success ? result.data : []);
      } catch {
        setAffected(null);
      }
    });
  }, [car.id, end, getToken, since]);

  useEffect(check, [check]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSubmit({ since, until: end, note });
  }

  const label = 'mb-1 block text-xs font-medium text-fg-soft';
  const wrongOrder = end !== null && end < since;

  return (
    <form onSubmit={handleSubmit} className="rounded-lg border border-line bg-surface-soft p-4">
      <p className="mb-3 text-sm font-medium">
        {repair ? 'Срок ремонта' : 'В ремонт'}: {car.model} {car.plate}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={label}>С какого дня</span>
          <input
            type="date"
            className={FIELD}
            value={since}
            min={repair && !started ? today() : undefined}
            disabled={started}
            onChange={(event) => setSince(event.target.value)}
          />
          {started && (
            <span className="mt-1 block text-xs text-fg-soft">Ремонт уже идёт — начало не меняется.</span>
          )}
        </label>

        <fieldset>
          <legend className={label}>До какого дня</legend>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name="repair-end"
                checked={!known}
                onChange={() => setKnown(false)}
                className="accent-brand"
              />
              срок неизвестен
            </label>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <input
                type="radio"
                name="repair-end"
                checked={known}
                onChange={() => setKnown(true)}
                className="accent-brand"
              />
              по дату
              <input
                type="date"
                className={`${FIELD} w-auto`}
                value={until}
                min={repair && since < today() ? today() : since}
                disabled={!known}
                onChange={(event) => {
                  setKnown(true);
                  setUntil(event.target.value);
                }}
              />
            </label>
          </div>
        </fieldset>
      </div>

      {repair ? (
        repair.note && <p className="mt-3 text-sm text-fg-soft">Причина: {repair.note}</p>
      ) : (
        <>
          <label className="mt-3 block">
            <span className={label}>Что с машиной</span>
            <input
              className={FIELD}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Замена сцепления"
            />
          </label>

          <p className="mt-2 text-xs text-fg-soft">
            Причину видно в справочнике и в календаре. Можно оставить пустой.
          </p>
        </>
      )}

      {wrongOrder && (
        <p className="mt-3 text-sm text-bad-fg">Ремонт не может закончиться раньше, чем начался.</p>
      )}

      {/* Что сломается от этого ремонта — до того, как он записан. */}
      <div className="mt-4 rounded-md border border-line bg-surface p-3">
        {checking && affected === null && <p className="text-sm text-fg-soft">Проверяю брони…</p>}

        {affected !== null && affected.length === 0 && (
          <p className="text-sm text-fg-soft">На эти даты броней нет — ремонт никого не заденет.</p>
        )}

        {affected !== null && affected.length > 0 && (
          <>
            <p className="text-sm font-medium text-warn-fg">
              На эти даты есть брони: {affected.length}
            </p>
            <ul className="mt-2 grid gap-1.5">
              {affected.map((trip) => (
                <li key={trip.id} className="text-sm">
                  <span className="font-medium">
                    {tripLabelFrom(trip.id, trip.startsAt, trip.endsAt)}
                  </span>{' '}
                  <span className="text-fg-soft">
                    {formatPeriod(new Date(trip.startsAt), new Date(trip.endsAt))} · {trip.route} ·{' '}
                    {trip.authorName}
                    {trip.driverName && `, водитель ${trip.driverName}`}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-fg-soft">
              Эти брони не снимаются сами: перенесите поездку, пересадите её на другую машину или
              отмените — в карточке поездки. Авторам и АХО уйдёт сообщение о ремонте.
            </p>
          </>
        )}
      </div>

      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={pending || wrongOrder} className={BUTTON_PRIMARY}>
          {repair ? 'Сохранить срок' : 'В ремонт'}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} className={BUTTON_GHOST}>
          Отмена
        </button>
      </div>

      <p className="mt-3 text-xs text-fg-soft">
        Снять машину с ремонта можно в любой день, не дожидаясь срока, — кнопкой «Из ремонта».
        Пока машина в ремонте, выбрать её в заявке нельзя.
      </p>
    </form>
  );
}
