'use client';

import { BADGE, BADGE_DOT, BUTTON_SECONDARY } from '@/components/controls';
import { formatDay } from '@/lib/datetime';

import type { Car, CarRepair } from './queries';

/** «с 01.12, срок неизвестен» или «01.12 – 05.12». */
function repairPeriod(repair: CarRepair): string {
  const since = formatDay(new Date(`${repair.since}T12:00:00+03:00`));

  if (!repair.until) {
    return `с ${since}, срок неизвестен`;
  }
  return `${since} – ${formatDay(new Date(`${repair.until}T12:00:00+03:00`))}`;
}

interface CarRowProps {
  id?: string;
  car: Car;
  pending: boolean;
  onEdit: () => void;
  onStartRepair: () => void;
  onFinishRepair: () => void;
  /** Изменить срок идущего или запланированного ремонта. */
  onChangeTerm: (repair: CarRepair) => void;
  /** Прибавить пробег без поездки. */
  onAddMileage: () => void;
  /** Убрать ремонт, который ещё не начался. */
  onCancelPlanned: (repairId: string) => void;
  /** Решение по замечанию: «Исправлено»/«Принято» либо «В ремонт». */
  onDecideRemark: (tripId: number, decision: 'handled' | 'to_repair') => void;
}

export function CarRow({
  id,
  car,
  pending,
  onEdit,
  onStartRepair,
  onFinishRepair,
  onChangeTerm,
  onAddMileage,
  onCancelPlanned,
  onDecideRemark,
}: CarRowProps) {
  const planned = car.plannedRepair;

  return (
    <li id={id} className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{car.model}</span>
          <span className="font-mono text-sm text-fg-soft">{car.plate}</span>
          {car.inRepair ? (
            <span className={`${BADGE} bg-warn text-warn-fg`}>
              <span className={BADGE_DOT} aria-hidden />в ремонте
            </span>
          ) : (
            <span className={`${BADGE} bg-ok text-ok-fg`}>
              <span className={BADGE_DOT} aria-hidden />
              исправна
            </span>
          )}
        </div>
        <p className="mt-0.5 text-sm text-fg-soft">
          {car.odometerKm === null
            ? 'Пробег не указан'
            : `Одометр ${car.odometerKm.toLocaleString('ru-RU')} км`}
          {car.repair && (
            <>
              {' · '}в ремонте {repairPeriod(car.repair)}
              {car.repair.note && `, ${car.repair.note}`}
            </>
          )}
        </p>

        {/* Ремонт, который ещё не начался: его видно заранее и можно убрать,
            пока он не наступил. */}
        {planned && (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-soft">
            <span>
              Запланирован ремонт {repairPeriod(planned)}
              {planned.note && `, ${planned.note}`}
            </span>
            <button
              type="button"
              onClick={() => onChangeTerm(planned)}
              disabled={pending}
              className="text-brand-text underline underline-offset-2 hover:no-underline"
            >
              изменить срок
            </button>
            <button
              type="button"
              onClick={() => onCancelPlanned(planned.id)}
              disabled={pending}
              className="text-brand-text underline underline-offset-2 hover:no-underline"
            >
              отменить
            </button>
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {car.inRepair && car.repair ? (
          <>
            <button
              type="button"
              onClick={onFinishRepair}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              Из ремонта
            </button>
            <button
              type="button"
              onClick={() => car.repair && onChangeTerm(car.repair)}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              Изменить срок
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onStartRepair}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              В ремонт
            </button>
            <button
              type="button"
              onClick={onAddMileage}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              Добавить пробег
            </button>
          </>
        )}
        <button type="button" onClick={onEdit} disabled={pending} className={BUTTON_SECONDARY}>
          Изменить
        </button>
        </div>
      </div>

      {/* Замечания и примечания из возвратов. Замечание требует решения,
          примечание достаточно принять к сведению — отсюда разные кнопки. */}
      {car.remarks.map((remark) => (
        <div
          key={remark.tripId}
          className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-line bg-surface-soft px-3 py-2 text-sm"
        >
          <span className="min-w-0 flex-1">
            <span className={remark.isRemark ? 'text-warn-fg' : 'text-fg-soft'}>
              {remark.isRemark ? 'Замечание' : 'Примечание'}:
            </span>{' '}
            «{remark.text}», {formatDay(new Date(remark.at))}
            <span className="text-fg-soft">
              {' · '}поездка #{remark.tripId}, {remark.author}
            </span>
          </span>
          <span className="flex flex-wrap gap-2">
            {remark.isRemark && !car.inRepair && (
              <button
                type="button"
                onClick={() => onDecideRemark(remark.tripId, 'to_repair')}
                disabled={pending}
                className={BUTTON_SECONDARY}
              >
                В ремонт
              </button>
            )}
            <button
              type="button"
              onClick={() => onDecideRemark(remark.tripId, 'handled')}
              disabled={pending}
              className={BUTTON_SECONDARY}
            >
              {remark.isRemark ? 'Исправлено' : 'Принято'}
            </button>
          </span>
        </div>
      ))}
    </li>
  );
}
