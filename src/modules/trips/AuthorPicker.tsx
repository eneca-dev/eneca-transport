'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { X } from 'lucide-react';

import { FIELD } from '@/components/controls';
import { useTeamsAuth } from '@/components/TeamsAuth';

import { searchAuthorCandidates } from './actions';

import type { EmployeeOption } from '@/modules/employees/queries';

interface AuthorPickerProps {
  /** `null` — заявка принадлежит тому, кто её создаёт. */
  selected: EmployeeOption | null;
  onChange: (person: EmployeeOption | null) => void;
}

interface Found {
  query: string;
  items: EmployeeOption[];
}

const EMPTY: Found = { query: '', items: [] };

/**
 * Кому принадлежит заявка — только для АХО и рецепции.
 *
 * По умолчанию это сам создающий, без поиска. Найденный сотрудник заменяет
 * его в поле `trips.author_id`: ему уйдут все карточки о поездке, и он же
 * будет вносить показание одометра при возврате, если не было водителя —
 * как обычный автор своей заявки.
 */
export function AuthorPicker({ selected, onChange }: AuthorPickerProps) {
  const { getToken } = useTeamsAuth();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found>(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const search = useCallback(
    (text: string) => {
      startTransition(async () => {
        try {
          const result = await searchAuthorCandidates(await getToken(), text);
          if (result.success) {
            setFound({ query: text, items: result.data });
            setError(null);
          } else {
            setError(result.error);
          }
        } catch {
          setError('Не удалось связаться с сервером.');
        }
      });
    },
    [getToken],
  );

  const text = query.trim();

  useEffect(() => {
    if (text.length < 2) {
      return;
    }
    const timer = setTimeout(() => search(text), 300);
    return () => clearTimeout(timer);
  }, [text, search]);

  function pick(person: EmployeeOption) {
    onChange(person);
    setOpen(false);
    setQuery('');
    setFound(EMPTY);
  }

  function close() {
    setOpen(false);
    setQuery('');
    setFound(EMPTY);
    setError(null);
  }

  const items = found.query === text ? found.items : [];
  const searching = pending || (text.length >= 2 && found.query !== text);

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
        <div className="mt-2">
          <input
            className={FIELD}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Фамилия или имя"
            autoFocus
          />

          {error && <p className="mt-1 text-xs text-bad-fg">{error}</p>}

          {text.length > 0 && text.length < 2 && (
            <p className="mt-1 text-xs text-fg-soft">Введите хотя бы две буквы.</p>
          )}

          {searching && !error && <p className="mt-1 text-xs text-fg-soft">Ищу…</p>}

          {!searching && !error && text.length >= 2 && items.length === 0 && (
            <p className="mt-1 text-xs text-fg-soft">Никого не нашлось.</p>
          )}

          {items.length > 0 && (
            <ul className="mt-1 divide-y divide-line overflow-hidden rounded-md border border-line bg-surface">
              {items.map((person) => (
                <li key={person.id}>
                  <button
                    type="button"
                    onClick={() => pick(person)}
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
            onClick={close}
            className="mt-2 text-xs text-fg-soft underline underline-offset-2"
          >
            Закрыть поиск
          </button>
        </div>
      )}
    </div>
  );
}
