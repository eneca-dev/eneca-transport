import 'server-only';
import { CloudAdapter, ConfigurationBotFrameworkAuthentication } from 'botbuilder';

import { serverEnv } from '@/config/env';

/**
 * Адаптер Bot Framework для Teams-бота. Все параметры берутся из переменных
 * окружения, поэтому смена регистрации бота не требует правок кода.
 * Бот заведён в Teams Developer Portal, и MICROSOFT_APP_ID не совпадает с
 * NEXT_PUBLIC_ENTRA_CLIENT_ID вкладки: портал создаёт боту отдельную
 * регистрацию приложения.
 * Боту SSO не нужен — сотрудник определяется по данным из активности Teams.
 */
let adapter: CloudAdapter | undefined;

export function getTeamsAdapter(): CloudAdapter {
  if (!adapter) {
    if (process.env.MICROSOFT_APP_TYPE?.trim().toLowerCase() !== 'singletenant') {
      throw new Error('MICROSOFT_APP_TYPE должен быть SingleTenant. См. .env.example');
    }

    const authentication = new ConfigurationBotFrameworkAuthentication({
      MicrosoftAppType: 'SingleTenant',
      MicrosoftAppId: serverEnv.teamsBotId,
      MicrosoftAppPassword: serverEnv.teamsBotPassword,
      MicrosoftAppTenantId: serverEnv.teamsBotTenantId,
    });
    adapter = new CloudAdapter(authentication);
    adapter.onTurnError = async (_context, error) => {
      console.error('Ошибка обработки активности Teams-бота', error);
    };
  }
  return adapter;
}
