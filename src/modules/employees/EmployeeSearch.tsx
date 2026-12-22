'use client';

import { useState } from 'react';

import { FIELD } from '@/components/controls';
import { useTeamsAuth } from '@/components/TeamsAuth';

import { useEmployeeDirectory } from './directory';
import { matchEmployees } from './match';

import type { EmployeeOption } from './queries';

interface EmployeeSearchProps {
  /** Кого не предлагать: уже выбранных, самого автора. */
  excludeIds: string[];
  onPick: (person: EmployeeOption) => void;
  onClose: () => void;
}

/**
 * Поле поиска сотрудника с вариантами под ним.
 *
 * Ищет по справочнику, загруженному в браузер один раз (`directory`), поэтому
 * без паузы на ввод и без «Ищу…» на каждую букву.
 */
export function EmployeeSearch({ excludeIds, onPick, onClose }: EmployeeSearchProps) {
  const { getToken } = useTeamsAuth();
  const directory = useEmployeeDirectory(getToken);
  const [query, setQuery] = useState('');

  const text = query.trim();
  const items =
    directory.status === 'ready' && text.length >= 2
      ? matchEmployees(
          directory.items.filter((person) => !excludeIds.includes(person.id)),
          text,
        )
      : [];

  return (
    <div className="mt-2">
      <input
        className={FIELD}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Фамилия или имя"
        autoFocus
      />

      {directory.status === 'error' && (
        <p className="mt-1 text-xs text-bad-fg">{directory.error}</p>
      )}

      {text.length > 0 && text.length < 2 && (
        <p className="mt-1 text-xs text-fg-soft">Введите хотя бы две буквы.</p>
      )}

      {directory.status === 'loading' && text.length >= 2 && (
        <p className="mt-1 text-xs text-fg-soft">Загружаю список сотрудников…</p>
      )}

      {directory.status === 'ready' && text.length >= 2 && items.length === 0 && (
        <p className="mt-1 text-xs text-fg-soft">Никого не нашлось.</p>
      )}

      {items.length > 0 && (
        <ul className="mt-1 divide-y divide-line overflow-hidden rounded-md border border-line bg-surface">
          {items.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                onClick={() => onPick(person)}
                className="flex w-full flex-col items-start px-3 py-2 text-left transition-colors hover:bg-surface-soft"
              >
                <span className="text-sm">{person.displayName}</span>
                {(person.department ?? person.jobTitle) && (
                  <span className="text-xs text-fg-soft">
                    {[person.jobTitle, person.department].filter(Boolean).join(' · ')}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={onClose}
        className="mt-2 text-xs text-fg-soft underline underline-offset-2"
      >
        Закрыть поиск
      </button>
    </div>
  );
}
