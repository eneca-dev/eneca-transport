'use client';

import { BUTTON_PRIMARY, FIELD } from '@/components/controls';

import { AuthorPicker } from './AuthorPicker';
import { shiftEndDate } from './booking';
import { ParticipantPicker } from './ParticipantPicker';

import type { FormEvent } from 'react';
import type { EmployeeOption } from '@/modules/employees/queries';

/** Что человек заполняет на первом шаге Э2. */
export interface TripDetails {
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  route: string;
  contract: string;
  purpose: string;
  participants: EmployeeOption[];
  needsDriver: boolean;
  /**
   * В область — нужны документы финотдела, по Минску — нет. `null` — автор
   * ещё не выбрал: значения по умолчанию нет намеренно, ошибка в любую
   * сторону либо задержит выезд, либо отправит людей без документов.
   */
  needsDocuments: boolean | null;
  /**
   * Кому принадлежит заявка. `null` — тому, кто создаёт. Выбрать другого
   * может только АХО или рецепция, когда бронируют машину по чужой просьбе —
   * см. `canAssignAuthor`.
   */
  author: EmployeeOption | null;
}

interface TripDetailsStepProps {
  value: TripDetails;
  pending: boolean;
  /** АХО и рецепция могут назначить автором другого сотрудника. */
  canAssignAuthor: boolean;
  onChange: (details: TripDetails) => void;
  onNext: () => void;
}

const LABEL = 'mb-1 block text-xs font-medium text-fg-soft';

export function TripDetailsStep({
  value,
  pending,
  canAssignAuthor,
  onChange,
  onNext,
}: TripDetailsStepProps) {
  function set<K extends keyof TripDetails>(key: K, next: TripDetails[K]) {
    onChange({ ...value, [key]: next });
  }

  /** Возврат сдвигается вместе с выездом — длительность поездки та же. */
  function setStartDate(next: string) {
    onChange({
      ...value,
      startDate: next,
      endDate: shiftEndDate(value.endDate, value.startDate, next),
    });
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onNext();
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="grid gap-4 sm:grid-cols-2">
        {/* Пока по «Далее» идёт запрос занятости, даты не меняются: иначе шаг 2
            показал бы занятость за прежние даты. */}
        <fieldset disabled={pending}>
          <legend className={LABEL}>Выезд</legend>
          <div className="flex gap-2">
            <input
              type="date"
              className={FIELD}
              value={value.startDate}
              onChange={(event) => setStartDate(event.target.value)}
              aria-label="Дата выезда"
            />
            <input
              type="time"
              className={FIELD}
              value={value.startTime}
              onChange={(event) => set('startTime', event.target.value)}
              aria-label="Время выезда"
            />
          </div>
        </fieldset>

        <fieldset disabled={pending}>
          <legend className={LABEL}>Возврат</legend>
          <div className="flex gap-2">
            <input
              type="date"
              className={FIELD}
              value={value.endDate}
              onChange={(event) => set('endDate', event.target.value)}
              aria-label="Дата возврата"
            />
            <input
              type="time"
              className={FIELD}
              value={value.endTime}
              onChange={(event) => set('endTime', event.target.value)}
              aria-label="Время возврата"
            />
          </div>
        </fieldset>
      </div>

      <fieldset className="mt-4">
        <legend className={LABEL}>Куда</legend>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name="needsDocuments"
              checked={value.needsDocuments === false}
              onChange={() => set('needsDocuments', false)}
              className="accent-brand"
            />
            по Минску
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name="needsDocuments"
              checked={value.needsDocuments === true}
              onChange={() => set('needsDocuments', true)}
              className="accent-brand"
            />
            в область
          </label>
        </div>
        <p className="mt-1 text-xs text-fg-soft">
          {value.needsDocuments === false
            ? 'По Минску документы не нужны: заявка сразу идёт на рецепцию.'
            : 'В область документы готовит финотдел, ключи выдают вместе с ними.'}
        </p>
      </fieldset>

      <label className="mt-4 block">
        <span className={LABEL}>Маршрут</span>
        <input
          className={FIELD}
          value={value.route}
          onChange={(event) => set('route', event.target.value)}
          placeholder="Минск → Гомель → Минск"
        />
      </label>

      {canAssignAuthor && (
        <div className="mt-4">
          <span className={LABEL}>Кому принадлежит заявка</span>
          <AuthorPicker selected={value.author} onChange={(person) => set('author', person)} />
          <p className="mt-1 text-xs text-fg-soft">
            Если бронируете по чужой просьбе — выберите этого сотрудника: ему придут все карточки
            о поездке, и он отвечает за возврат, если без водителя.
          </p>
        </div>
      )}

      <div className="mt-4">
        <span className={LABEL}>Участники</span>
        <ParticipantPicker
          selected={value.participants}
          onChange={(people) => set('participants', people)}
        />
        <p className="mt-1 text-xs text-fg-soft">
          Остальные, кто едет в этой поездке. Каждому придёт уведомление с деталями.
        </p>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={LABEL}>Договор</span>
          <input
            className={FIELD}
            value={value.contract}
            onChange={(event) => set('contract', event.target.value)}
            placeholder="45/2026"
          />
        </label>
        <label className="block">
          <span className={LABEL}>Цель</span>
          <input
            className={FIELD}
            value={value.purpose}
            onChange={(event) => set('purpose', event.target.value)}
            placeholder="Авторский надзор на объекте"
          />
        </label>
      </div>

      <fieldset className="mt-4">
        <legend className={LABEL}>Нужен водитель</legend>
        <div className="flex gap-4">
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name="needsDriver"
              checked={value.needsDriver}
              onChange={() => set('needsDriver', true)}
              className="accent-brand"
            />
            да
          </label>
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="radio"
              name="needsDriver"
              checked={!value.needsDriver}
              onChange={() => set('needsDriver', false)}
              className="accent-brand"
            />
            {value.author ? `нет, за рулём ${value.author.displayName}` : 'нет, поеду сам'}
          </label>
        </div>
      </fieldset>

      <div className="mt-6 flex justify-end">
        <button type="submit" disabled={pending} className={BUTTON_PRIMARY}>
          Далее →
        </button>
      </div>
    </form>
  );
}
