'use client';

import { useState } from 'react';
import { Plus, X } from 'lucide-react';

import { useTeamsAuth } from '@/components/TeamsAuth';
import { useEmployeeDirectory } from '@/modules/employees/directory';
import { EmployeeSearch } from '@/modules/employees/EmployeeSearch';

import type { EmployeeOption } from '@/modules/employees/queries';

interface ParticipantPickerProps {
  selected: EmployeeOption[];
  onChange: (people: EmployeeOption[]) => void;
}

/**
 * Выбор участников поездки.
 *
 * Справочник начинает загружаться, как только форма открылась, а не по
 * нажатию «добавить»: к тому моменту, как человек дойдёт до поля, он уже в
 * браузере, и поиск отвечает сразу.
 */
export function ParticipantPicker({ selected, onChange }: ParticipantPickerProps) {
  const { employee, getToken } = useTeamsAuth();
  useEmployeeDirectory(getToken);

  const [open, setOpen] = useState(false);

  function add(person: EmployeeOption) {
    if (!selected.some((chosen) => chosen.id === person.id)) {
      onChange([...selected, person]);
    }
    setOpen(false);
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {selected.map((person) => (
          <span
            key={person.id}
            className="inline-flex items-center gap-1 rounded-full bg-surface-soft px-2.5 py-1 text-sm"
          >
            {person.displayName}
            <button
              type="button"
              onClick={() => onChange(selected.filter((chosen) => chosen.id !== person.id))}
              aria-label={`Убрать ${person.displayName}`}
              className="text-fg-soft transition-colors hover:text-fg"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        ))}

        {!open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 py-1 text-sm text-fg-soft transition-colors hover:text-fg"
          >
            <Plus className="size-3.5" aria-hidden />
            добавить
          </button>
        )}
      </div>

      {open && (
        <EmployeeSearch
          // Автор уже в поездке, предлагать его участником незачем.
          excludeIds={[employee.id, ...selected.map((person) => person.id)]}
          onPick={add}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
