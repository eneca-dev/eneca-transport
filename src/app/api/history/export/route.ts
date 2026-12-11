import 'server-only';

import { z } from 'zod';

import { AccessError, requireRole } from '@/lib/auth/currentEmployee';
import { buildJournalWorkbook } from '@/modules/history/journalExport';
import { listHistory, listRepairMileage } from '@/modules/history/queries';

/**
 * Выгрузка в Excel (Э7) по машинам или по водителям — лист на каждую машину
 * или водителя в формате бумажного журнала выездов. Фильтры экрана сужают
 * данные, `groupBy` решает, как их разложить.
 *
 * Отдельный route handler, а не Server Action: тот отдаёт JSON, а здесь
 * нужен файл. Токен передаётся так же, как в `/api/auth/me` — в заголовке
 * Authorization, а не в cookie.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const filtersSchema = z
  .object({
    since: z.string().regex(DATE, 'Укажите начало периода'),
    until: z.string().regex(DATE, 'Укажите конец периода'),
    carId: z.string().uuid().nullable(),
    driverId: z.string().uuid().nullable(),
    employeeId: z.string().uuid().nullable(),
    department: z.string().trim().max(200).nullable(),
    groupBy: z.enum(['car', 'driver']),
  })
  .refine((value) => value.until >= value.since, { message: 'Конец периода раньше начала' });

export async function POST(request: Request): Promise<Response> {
  const authorization = request.headers.get('authorization');
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;

  if (!token) {
    return Response.json({ success: false, error: 'Нет токена' }, { status: 401 });
  }

  try {
    await requireRole(token, 'aho', 'finance');
  } catch (error) {
    if (error instanceof AccessError) {
      return Response.json({ success: false, error: error.message }, { status: 403 });
    }
    console.error('Выгрузка: проверка доступа не удалась', error);
    return Response.json({ success: false, error: 'Сервер не ответил. Попробуйте ещё раз.' }, { status: 500 });
  }

  const body = await request.json().catch(() => null);
  const parsed = filtersSchema.safeParse(body);

  if (!parsed.success) {
    return Response.json({ success: false, error: parsed.error.issues[0].message }, { status: 400 });
  }

  const { since, until, carId, driverId, employeeId, department, groupBy } = parsed.data;

  // Те же фильтры, что на экране: файл должен совпадать с показанным списком.
  const { rows } = await listHistory({
      since,
      until,
      carId: carId ?? undefined,
      driverId: driverId ?? undefined,
      employeeId: employeeId ?? undefined,
      department: department || undefined,
  });

  // Пробег без поездки — только в журнале машин и без фильтров по людям:
  // ни сотрудника, ни водителя, ни отдела у него нет.
  const mileage =
    groupBy === 'car' && !driverId && !employeeId && !department
      ? await listRepairMileage({ since, until, carId: carId ?? undefined })
      : [];

  const workbook = buildJournalWorkbook(rows, { since, until, groupBy }, mileage);
  const buffer = await workbook.xlsx.writeBuffer();
  // Имя файла — только ASCII: кириллица в Content-Disposition требует
  // RFC 5987-кодирования, а клиент всё равно переопределяет имя сам.
  const filename = `journal-${since}-${until}.xlsx`;

  return new Response(buffer, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
