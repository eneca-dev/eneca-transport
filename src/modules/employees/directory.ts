import { useEffect, useSyncExternalStore } from 'react';

import { readApi } from '@/lib/readApi';

import type { EmployeeOption } from './queries';

/**
 * Справочник сотрудников в браузере.
 *
 * Загружается один раз за открытие вкладки и общий для всех полей поиска:
 * участники, автор, правка заявки. Дальше поиск идёт без сервера, поэтому
 * совпадения появляются сразу по мере набора, а не через круг до Vercel и
 * базы на каждую букву.
 *
 * Грузится обычным GET (`/api/employees`), а не Server Action: действия
 * идут по очереди, и справочник задержал бы «Далее» на шаге участников.
 *
 * Хранится вне React: открыть и закрыть поиск, перейти на шаг вперёд и назад
 * — и справочник не загружается заново.
 */

export type DirectoryState =
  | { status: 'loading' }
  | { status: 'ready'; items: EmployeeOption[] }
  | { status: 'error'; error: string };

let state: DirectoryState = { status: 'loading' };
let started = false;
const listeners = new Set<() => void>();

function publish(next: DirectoryState) {
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function load(getToken: () => Promise<string>) {
  try {
    const result = await readApi<EmployeeOption[]>('/api/employees', await getToken());
    publish(
      result.success
        ? { status: 'ready', items: result.data }
        : { status: 'error', error: result.error },
    );
  } catch {
    publish({ status: 'error', error: 'Не удалось связаться с сервером.' });
  }
  // После ошибки следующее открытие поиска попробует снова.
  if (state.status === 'error') {
    started = false;
  }
}

/** Справочник; первый вызов запускает загрузку. */
export function useEmployeeDirectory(getToken: () => Promise<string>): DirectoryState {
  useEffect(() => {
    if (!started) {
      started = true;
      if (state.status === 'error') {
        publish({ status: 'loading' });
      }
      void load(getToken);
    }
  }, [getToken]);

  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}
