import { readAsEmployee } from '@/lib/auth/bearer';
import { countAttention } from '@/modules/nav/queries';

/** Числа для красных точек у разделов. Роль не нужна: считается по своим правам. */
export async function GET(request: Request): Promise<Response> {
  return readAsEmployee(request, (employee) => countAttention(employee), 'Не удалось посчитать дела.');
}
