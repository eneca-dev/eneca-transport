'use client';

import { useState } from 'react';
import { X } from 'lucide-react';

import { EmployeeSearch } from '@/modules/employees/EmployeeSearch';

import type { EmployeeOption } from '@/modules/employees/queries';

interface AuthorPickerProps {
  /** `null` — заявка принадлежит тому, кто её создаёт. */
  selected: EmployeeOption | null;
  onChange: (person: EmployeeOption | null) => void;
}

/**
 * Кому принадлежит заявка — только для АХО и рецепции.
 *
 * По умолчанию это сам создающий, без поиска. Найденный сотрудник заменяет
 * его в поле `trips.author_id`: ему уйдут все карточки о поездке, и он же
 * будет вносить показание одометра при возврате, если не было водителя —
 * как обычный автор своей заявки. Поле скрыто от остальных, а право
 * назначить другого автора сервер проверяет в `createTrip`.
 */
export function AuthorPicker({ selected, onChange }: AuthorPickerProps) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      {selected ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-surface-soft px-2.5 py-1 text-sm">
          {selected.displayName}
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label="Вернуть себя автором"
            className="text-fg-soft transition-colors hover:text-fg"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </span>
      ) : (
        !open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 py-1 text-sm text-fg-soft transition-colors hover:text-fg"
          >
            вы — выбрать другого
          </button>
        )
      )}

      {open && (
        <EmployeeSearch
          excludeIds={[]}
          onPick={(person) => {
            onChange(person);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
