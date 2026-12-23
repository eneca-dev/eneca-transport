import 'server-only';

import { AccessError, requireEmployee } from '@/lib/auth/currentEmployee';

import type { Employee } from '@/modules/employees/queries';

/**
 * Чтение данных через route handler, а не Server Action.
 *
 * Next.js отправляет Server Actions одного клиента строго по очереди: пока
 * считаются красные точки или грузится справочник, данные открытого экрана
 * ждут. Обычный GET в эту очередь не встаёт и идёт параллельно. Токен — в
 * заголовке Authorization, как в `/api/auth/me`.
 */

type Handler<T> = (employee: Employee) => Promise<T>;

/** Неверный запрос: текст показывается человеку как есть, ответ — 400. */
export class RequestError extends Error {}

export async function readAsEmployee<T>(
  request: Request,
  handler: Handler<T>,
  failure: string,
): Promise<Response> {
  const authorization = request.headers.get('authorization');
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;

  if (!token) {
    return Response.json({ success: false, error: 'Нет токена' }, { status: 401 });
  }

  try {
    const employee = await requireEmployee(token);
    const data = await handler(employee);
    return Response.json(
      { success: true, data },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    if (error instanceof AccessError) {
      return Response.json({ success: false, error: error.message }, { status: 403 });
    }
    if (error instanceof RequestError) {
      return Response.json({ success: false, error: error.message }, { status: 400 });
    }
    console.error(failure, error);
    return Response.json({ success: false, error: failure }, { status: 500 });
  }
}
