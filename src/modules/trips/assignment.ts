import { DRIVER_TELEGRAM_ENABLED } from '@/config/app';

/**
 * Состояние подтверждения у только что назначенного водителя.
 *
 * Без Telegram подтверждать некому и нечем: рецепция договаривается с
 * водителем по телефону, поэтому назначение сразу считается подтверждённым.
 * Иначе карточка поездки вечно показывала бы «ожидается подтверждение».
 */
export const ASSIGNED_DRIVER_CONFIRMATION = DRIVER_TELEGRAM_ENABLED ? 'pending' : 'confirmed';
