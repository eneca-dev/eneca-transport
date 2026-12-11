'use client';

import { BUTTON_GHOST, BUTTON_PRIMARY } from '@/components/controls';
import { formatMoment } from '@/lib/datetime';

import type { TripOptions } from './actions';
import type { TripDetails } from './TripDetailsStep';

interface ReviewStepProps {
  details: TripDetails;
  options: TripOptions;
  carId: string;
  driverId: string | null;
  startsAt: Date;
  endsAt: Date;
  pending: boolean;
  onBack: () => void;
  onSubmit: () => void;
}

export function ReviewStep({
  details,
  options,
  carId,
  driverId,
  startsAt,
  endsAt,
  pending,
  onBack,
  onSubmit,
}: ReviewStepProps) {
  const car = options.cars.find((option) => option.id === carId);
  const driver = driverId ? options.drivers.find((option) => option.id === driverId) : null;

  const rows: { label: string; value: string }[] = [
    { label: 'Выезд', value: formatMoment(startsAt) },
    { label: 'Возврат', value: formatMoment(endsAt) },
    {
      label: 'Куда',
      value: details.needsDocuments === false ? 'по Минску, без документов' : 'в область, документы готовит финотдел',
    },
    { label: 'Маршрут', value: details.route },
    ...(details.author
      ? [{ label: 'Автор поездки', value: details.author.displayName }]
      : []),
    {
      label: 'Едут',
      value: [details.author?.displayName ?? 'вы', ...details.participants.map((p) => p.displayName)].join(', '),
    },
    { label: 'Договор', value: details.contract },
    { label: 'Цель', value: details.purpose },
    { label: 'Машина', value: car ? `${car.model} ${car.plate}` : '—' },
    {
      label: 'Водитель',
      value: details.needsDriver
        ? (driver?.fullName ?? '—')
        : details.author
          ? `без водителя, за рулём ${details.author.displayName}`
          : 'без водителя, поеду сам',
    },
  ];

  return (
    <div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="col-span-2 grid grid-cols-subgrid">
            <dt className="text-fg-soft">{row.label}</dt>
            <dd className="min-w-0 break-words">{row.value}</dd>
          </div>
        ))}
      </dl>

      <p className="mt-4 text-xs text-fg-soft">
        При отправке машина и водитель проверяются заново: за время заполнения их могли занять.
      </p>

      <div className="mt-6 flex justify-between gap-2">
        <button type="button" onClick={onBack} disabled={pending} className={BUTTON_GHOST}>
          ← Назад
        </button>
        <button
          type="button"
          onClick={onSubmit}
          disabled={pending}
          className={BUTTON_PRIMARY}
        >
          {pending ? 'Отправляю…' : 'Отправить'}
        </button>
      </div>
    </div>
  );
}
