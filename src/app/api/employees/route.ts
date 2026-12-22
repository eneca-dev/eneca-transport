import { readAsEmployee } from '@/lib/auth/bearer';
import { listActiveEmployees } from '@/modules/employees/queries';

/**
 * Справочник действующих сотрудников для поиска участников и автора в Э2.
 *
 * Отдаётся любому вошедшему: прежний поиск по буквам тоже находил любого, а
 * имя, должность и отдел видны каждому в Teams. Кого можно назначить автором,
 * сервер проверяет отдельно в `createTrip`.
 */
export async function GET(request: Request): Promise<Response> {
  return readAsEmployee(
    request,
    () => listActiveEmployees(),
    'Не удалось загрузить список сотрудников.',
  );
}
