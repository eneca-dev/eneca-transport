'use client';

import { useState } from 'react';

import { BUTTON_GHOST, BUTTON_PRIMARY, FIELD } from '@/components/controls';

import type { FormEvent } from 'react';
import type { MileageInput } from './actions';

interface MileageFormProps {
  /** Машина для заголовка: «Polo 1234 AB-7». */
  carLabel: string;
  /** Текущий одометр: от него считается, сколько прибавилось. */
  odometerKm: number | null;
  /** `finish` — снять с ремонта, `add` — просто записать пробег. */
  mode: 'finish' | 'add';
  pending: boolean;
  onSubmit: (input: MileageInput) => void;
  onCancel: () => void;
}

const km = (value: number) => `${value.toLocaleString('ru-RU')} км`;

/**
 * Пробег без поездки — например, в ремонт и обратно.
 *
 * Вводится показание одометра, а не прибавка: АХО смотрит на приборную
 * панель. Разницу считает база, а здесь она только показывается, чтобы
 * опечатку было видно до сохранения. Без этой записи километры приписались
 * бы следующей поездке.
 */
export function MileageForm({
  carLabel,
  odometerKm,
  mode,
  pending,
  onSubmit,
  onCancel,
}: MileageFormProps) {
  const [reading, setReading] = useState('');
  const [note, setNote] = useState('');

  const value = reading.trim() === '' ? null : Number(reading);
  const added = value !== null && odometerKm !== null ? value - odometerKm : null;
  const valid =
    value === null
      ? mode === 'finish'
      : Number.isInteger(value) && (added === null || added >= (mode === 'add' ? 1 : 0));

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    onSubmit({ odometerKm: value, note });
  }

  const label = 'mb-1 block text-xs font-medium text-fg-soft';

  let hint: string;
  if (odometerKm === null) {
    hint = 'У машины не указан одометр — сначала укажите его в «Изменить».';
  } else if (added === null) {
    hint = `Сейчас записано ${km(odometerKm)}.`;
  } else if (added < 0) {
    hint = `Меньше записанного (${km(odometerKm)}). Проверьте цифры.`;
  } else if (added === 0) {
    hint = `Совпадает с записанным (${km(odometerKm)}) — пробега не было.`;
  } else {
    hint = `Пробег без поездки: +${km(added)} (было ${km(odometerKm)}).`;
  }

  return (
    <form onSubmit={handleSubmit} className="rounded-lg border border-line bg-surface-soft p-4">
      <p className="mb-3 text-sm font-medium">
        {mode === 'finish' ? 'Из ремонта' : 'Добавить пробег'}: {carLabel}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className={label}>Показание одометра сейчас, км</span>
          <input
            className={FIELD}
            inputMode="numeric"
            value={reading}
            onChange={(event) => setReading(event.target.value.replace(/[^\d]/g, ''))}
            placeholder={odometerKm === null ? '' : String(odometerKm)}
            autoFocus
          />
        </label>
        <label className="block">
          <span className={label}>Пояснение</span>
          <input
            className={FIELD}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="необязательно"
          />
        </label>
      </div>

      <p className={`mt-2 text-xs ${added !== null && added < 0 ? 'text-bad-fg' : 'text-fg-soft'}`}>
        {hint}
        {mode === 'finish' && ' Если машина своим ходом не ездила, оставьте поле пустым.'}
      </p>

      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={pending || !valid} className={BUTTON_PRIMARY}>
          {mode === 'finish' ? 'Снять с ремонта' : 'Сохранить'}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} className={BUTTON_GHOST}>
          Отмена
        </button>
      </div>
    </form>
  );
}
