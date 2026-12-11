'use client';

import { useState, useTransition } from 'react';
import { X } from 'lucide-react';

import { BUTTON_GHOST, BUTTON_SECONDARY } from '@/components/controls';
import { useTeamsAuth } from '@/components/TeamsAuth';
import { cancelPlannedRepair, changeRepairTerm, finishRepair } from '@/modules/cars/actions';
import { MileageForm } from '@/modules/cars/MileageForm';
import { RepairForm } from '@/modules/cars/RepairForm';
import { toMinskDate } from '@/modules/trips/booking';

import { dateRange } from './spans';

import type { ActionResult } from '@/lib/types';
import type { Car } from '@/modules/cars/queries';
import type { CalendarRepair, CalendarRow } from './queries';

interface RepairPanelProps {
  row: CalendarRow;
  repair: CalendarRepair;
  /** После любого изменения календарь перечитывается. */
  onChanged: () => void;
  onClose: () => void;
}

type Mode = 'view' | 'term' | 'finish';

/**
 * Окно ремонта из календаря (решение 10.12): АХО видит ремонт на полосе и
 * правит его там же, не уходя в справочник машин.
 *
 * Действия те же, что в строке машины: изменить срок, снять с ремонта с
 * пробегом, отменить ещё не начавшийся. Код у них общий — `cars/actions`.
 */
export function RepairPanel({ row, repair, onChanged, onClose }: RepairPanelProps) {
  const { getToken } = useTeamsAuth();
  const [mode, setMode] = useState<Mode>('view');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const today = toMinskDate(new Date());
  const started = repair.since <= today;
  const finished = repair.until !== null && repair.until < today;
  const car = { id: repair.carId, model: row.title, plate: row.subtitle ?? '' };

  function run(action: (token: string) => Promise<ActionResult<Car[]>>) {
    startTransition(async () => {
      try {
        const result = await action(await getToken());
        if (result.success) {
          setError(null);
          onChanged();
          onClose();
        } else {
          setError(result.error);
        }
      } catch {
        setError('Не удалось связаться с сервером. Попробуйте ещё раз.');
      }
    });
  }

  return (
    <div className="mt-4 rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <p className="font-medium">
            Ремонт · {row.title} <span className="font-mono text-fg-soft">{row.subtitle}</span>
          </p>
          <p className="text-sm text-fg-soft">
            {dateRange(repair.since, repair.until)}
            {repair.until === null && ', срок неизвестен'}
            {repair.note && ` · ${repair.note}`}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={pending}
          aria-label="Закрыть"
          className={BUTTON_GHOST}
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      {error && (
        <p className="mb-3 rounded-md border border-bad-line bg-bad px-3 py-2 text-sm text-bad-fg">
          {error}
        </p>
      )}

      {mode === 'view' &&
        (finished ? (
          <p className="text-sm text-fg-soft">Ремонт закончился — менять его нельзя.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setMode('term')}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              Изменить срок
            </button>
            {started ? (
              <button
                type="button"
                onClick={() => setMode('finish')}
                disabled={pending}
                className={BUTTON_SECONDARY}
              >
                Из ремонта
              </button>
            ) : (
              <button
                type="button"
                onClick={() => run((token) => cancelPlannedRepair(token, repair.id))}
                disabled={pending}
                className={BUTTON_SECONDARY}
              >
                Отменить ремонт
              </button>
            )}
          </div>
        ))}

      {mode === 'term' && (
        <RepairForm
          car={car}
          repair={repair}
          pending={pending}
          onSubmit={(input) => run((token) => changeRepairTerm(token, repair.id, input))}
          onCancel={() => setMode('view')}
        />
      )}

      {mode === 'finish' && (
        <MileageForm
          carLabel={`${row.title} ${row.subtitle ?? ''}`.trim()}
          odometerKm={row.odometerKm}
          mode="finish"
          pending={pending}
          onSubmit={(input) => run((token) => finishRepair(token, repair.carId, input))}
          onCancel={() => setMode('view')}
        />
      )}
    </div>
  );
}
