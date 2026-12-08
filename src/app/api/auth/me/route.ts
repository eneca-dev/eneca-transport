import { verifyTeamsToken } from '@/lib/auth/verifyTeamsToken';

/**
 * Проверка входа через Entra ID: вкладка присылает токен из Teams,
 * сервер его валидирует и возвращает данные сотрудника.
 */
export async function POST(request: Request) {
  const authorization = request.headers.get('authorization');
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null;

  if (!token) {
    return Response.json({ success: false, error: 'Нет токена' }, { status: 401 });
  }

  try {
    const identity = await verifyTeamsToken(token);
    return Response.json({ success: true, data: identity });
  } catch (error) {
    // Причину отказа знает только журнал сервера: наружу она подсказывает,
    // что поправить в поддельном токене.
    console.error('Токен не прошёл проверку', error);
    return Response.json({ success: false, error: 'Токен не прошёл проверку' }, { status: 401 });
  }
}
