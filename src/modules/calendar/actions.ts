'use server';

import { z } from 'zod';

import { AccessError, requireEmployee } from '@/lib/auth/currentEmployee';

import { loadCalendar } from './queries';

import type { ActionResult } from '@/lib/types';
import type { CalendarData } from './queries';

/**
 * Календарь занятости (Э6). Виден всем сотрудникам: по нему планируют выезды
 * и находят, с кем договориться о машине. Подробности, которые нужны только
 * для работы (примечания к ремонту, причина отсутствия водителя), видят АХО и
 * рецепция — см. `staff` в `loadCalendar`.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const rangeSchema = z
  .object({
    since: z.string().regex(DATE, 'Укажите начало периода'),
    until: z.string().regex(DATE, 'Укажите конец периода'),
  })
  .refine((value) => value.until >= value.since, {
    message: 'Конец периода раньше начала',
    path: ['until'],
  });

export type CalendarRangeInput = z.infer<typeof rangeSchema>;

export async function loadCalendarRange(
  token: string,
  input: CalendarRangeInput,
): Promise<ActionResult<CalendarData>> {
  try {
    const employee = await requireEmployee(token);
    const aho = employee.roles.includes('aho');
    const staff = aho || employee.roles.includes('reception');

    const parsed = rangeSchema.safeParse(input);
    if (!parsed.success) {
      return { success: false, error: parsed.error.issues[0].message };
    }

    return {
      success: true,
      data: await loadCalendar(parsed.data.since, parsed.data.until, { staff, aho }),
    };
  } catch (error) {
    if (error instanceof AccessError) {
      return { success: false, error: error.message };
    }
    console.error('Не удалось загрузить календарь', error);
    return { success: false, error: 'Не удалось загрузить календарь.' };
  }
}
