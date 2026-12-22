'use client';

import { useState } from 'react';

import { BUTTON_GHOST, BUTTON_PRIMARY, FIELD } from '@/components/controls';

import { mileageWarning } from './mileageCheck';

import type { FormEvent } from 'react';
import type { ReturnFormInput } from './actions';

interface ReturnFormProps {
  /** Начальное показание: подсказка, чтобы человек не перепутал цифры. */
  odometerStartKm: number | null;
  /** Для проверки пробега: предел зависит от «Минск / область» и числа дней. */
  needsDocuments: boolean;
  keysIssuedAt: string | null;
  /**
   * Уже отправленный возврат. Задан — значит человек исправляет свои же
   * цифры: по требованиям до закрытия поездки это разрешено.
   */
  current?: {
    odometerKm: number | null;
    conditionOk: boolean | null;
    note: string | null;
    fuelLiters: number | null;
    fuelPlace: string | null;
  };
  pending: boolean;
  onSubmit: (input: ReturnFormInput) => void;
  onCancel: () => void;
  /**
   * Подписи для рецепции: она вносит данные за водителя и тем же нажатием
   * принимает ключи, поэтому «Отправить» и совет сдать ключи ей не подходят.
   */
  labels?: { title: string; submit: string; hint: string };
}

/**
 * Оформление возврата: одометр, состояние, примечание.
 *
 * Порядок как в требованиях к К8 и Т5: сначала показание, потом «всё ли в
 * порядке», потом примечание. Примечание необязательно, но его просят у всех —
 * забытые вещи находятся чаще, чем поломки.
 */
export function ReturnForm({
  odometerStartKm,
  needsDocuments,
  keysIssuedAt,
  current,
  pending,
  onSubmit,
  onCancel,
  labels,
}: ReturnFormProps) {
  const correcting = current?.odometerKm != null;

  const [odometer, setOdometer] = useState(
    current?.odometerKm != null ? String(current.odometerKm) : '',
  );
  const [conditionOk, setConditionOk] = useState(current?.conditionOk ?? true);
  const [note, setNote] = useState(current?.note ?? '');
  const [fuelLiters, setFuelLiters] = useState(
    current?.fuelLiters != null ? String(current.fuelLiters) : '',
  );
  const [fuelPlace, setFuelPlace] = useState(current?.fuelPlace ?? '');
  // Какое показание человек подтвердил как верное. Хранится само число, а не
  // флаг: поменял цифры — подтверждение к новому значению не относится.
  const [confirmedKm, setConfirmedKm] = useState<string | null>(null);

  const warning =
    odometer === ''
      ? null
      : mileageWarning(
          { odometerStartKm, odometerEndKm: Number(odometer), keysIssuedAt, needsDocuments },
          new Date(),
        );
  const needsConfirm = warning !== null && confirmedKm !== odometer;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (needsConfirm) return;
    onSubmit({
      // Пустое поле — не ноль: иначе поездка закрылась бы с нулевым пробегом.
      odometerKm: odometer === '' ? Number.NaN : Number(odometer),
      conditionOk,
      note,
      fuelLiters: fuelLiters === '' ? null : Number(fuelLiters.replace(',', '.')),
      fuelPlace,
    });
  }

  const label = 'mb-1 block text-xs font-medium text-fg-soft';
  const distance =
    odometerStartKm !== null && odometer !== '' ? Number(odometer) - odometerStartKm : null;

  return (
    <form onSubmit={handleSubmit} className="rounded-lg border border-line bg-surface-soft p-4">
      <p className="mb-3 text-sm font-medium">
        {labels?.title ?? (correcting ? 'Исправить показание' : 'Оформить возврат')}
      </p>

      {correcting && (
        <p className="mb-3 text-xs text-fg-soft">
          Исправить можно, пока рецепция не приняла ключи. Прежнее значение останется в истории
          показаний.
        </p>
      )}

      <label className="block">
        <span className={label}>Показание одометра, км</span>
        <input
          className={FIELD}
          value={odometer}
          onChange={(event) => setOdometer(event.target.value.replace(/\D/g, ''))}
          inputMode="numeric"
          placeholder={odometerStartKm !== null ? String(odometerStartKm) : '85136'}
          autoFocus
        />
      </label>

      <p className="mt-1 text-xs text-fg-soft">
        {odometerStartKm !== null ? (
          <>
            При выдаче было {odometerStartKm.toLocaleString('ru-RU')} км
            {distance !== null && distance >= 0 && (
              <> · пробег получится {distance.toLocaleString('ru-RU')} км</>
            )}
            {distance !== null && distance < 0 && (
              <span className="text-bad-fg"> · это меньше начального, проверьте цифры</span>
            )}
          </>
        ) : (
          'Начальное показание неизвестно — обратитесь в АХО.'
        )}
      </p>

      {warning !== null && (
        <div className="mt-2 rounded-md border border-line bg-warn p-2 text-xs text-warn-fg">
          <p>{warning}</p>
          <label className="mt-2 flex items-center gap-1.5 font-medium">
            <input
              type="checkbox"
              checked={confirmedKm === odometer}
              onChange={(event) => setConfirmedKm(event.target.checked ? odometer : null)}
              className="accent-brand"
            />
            Сверил(а) с приборной панелью, показание верное
          </label>
          <p className="mt-1">АХО и рецепция получат уведомление о большом пробеге.</p>
        </div>
      )}

      <fieldset className="mt-4">
        <legend className={label}>Всё в порядке с машиной?</legend>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name="condition"
              checked={conditionOk}
              onChange={() => setConditionOk(true)}
              className="accent-brand"
            />
            да
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name="condition"
              checked={!conditionOk}
              onChange={() => setConditionOk(false)}
              className="accent-brand"
            />
            есть замечание
          </label>
        </div>
      </fieldset>

      <div className="mt-4 flex gap-3">
        <label className="flex-1">
          <span className={label}>Заправка, литры</span>
          <input
            className={FIELD}
            value={fuelLiters}
            onChange={(event) => setFuelLiters(event.target.value.replace(/[^\d.,]/g, ''))}
            inputMode="decimal"
            placeholder="необязательно"
          />
        </label>
        <label className="flex-1">
          <span className={label}>Место заправки</span>
          <input
            className={FIELD}
            value={fuelPlace}
            onChange={(event) => setFuelPlace(event.target.value)}
            placeholder="необязательно"
          />
        </label>
      </div>

      <label className="mt-4 block">
        <span className={label}>
          {conditionOk ? 'Примечание' : 'Что с машиной'}
        </span>
        <input
          className={FIELD}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={
            conditionOk ? 'мусор, забытые вещи — необязательно' : 'спускает заднее колесо'
          }
        />
      </label>

      <p className="mt-1 text-xs text-fg-soft">
        {conditionOk
          ? 'Если нашли чужие вещи или мусор — напишите, АХО увидит.'
          : 'Замечание уйдёт в АХО, она решит, отправлять ли машину в ремонт.'}
      </p>

      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={pending || needsConfirm} className={BUTTON_PRIMARY}>
          {labels?.submit ?? (correcting ? 'Сохранить' : 'Отправить')}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} className={BUTTON_GHOST}>
          Отмена
        </button>
      </div>

      {labels ? (
        <p className="mt-3 text-xs text-fg-soft">{labels.hint}</p>
      ) : (
        !correcting && (
          <p className="mt-3 text-xs text-fg-soft">
            После отправки сдайте ключи на рецепции — поездка закроется, когда их примут.
          </p>
        )
      )}
    </form>
  );
}
