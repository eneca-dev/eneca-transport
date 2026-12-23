import type { ActionResult } from '@/lib/types';

/**
 * GET к своему route handler с токеном Teams. Ответ — в том же виде, что у
 * Server Actions, поэтому вызывающему коду всё равно, откуда пришли данные.
 */
export async function readApi<T>(path: string, token: string): Promise<ActionResult<T>> {
  try {
    const response = await fetch(path, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      // Повисший запрос (обрыв сети в мобильном Teams) не должен держать
      // кнопки заблокированными: через 20 секунд — обычная ошибка связи.
      // В старом Safari (iOS до 16) `AbortSignal.timeout` нет — там без тайм-аута.
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined,
    });
    return (await response.json()) as ActionResult<T>;
  } catch {
    return { success: false, error: 'Не удалось связаться с сервером.' };
  }
}
