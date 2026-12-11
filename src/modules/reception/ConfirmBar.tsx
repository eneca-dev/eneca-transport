'use client';

import { BUTTON_GHOST, BUTTON_PRIMARY_SM } from '@/components/controls';

interface ConfirmBarProps {
  /** Что произойдёт — полным предложением, с номером заявки. */
  text: string;
  confirmLabel: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Вопрос «точно?» прямо под строкой.
 *
 * `window.confirm` в Teams не показывается, и действие проходит молча —
 * поэтому вопрос задаётся своей формой (CLAUDE.md, «Чего не делать»).
 */
export function ConfirmBar({ text, confirmLabel, pending, onConfirm, onCancel }: ConfirmBarProps) {
  return (
    <div className="mt-2 rounded-md border border-line-strong bg-warn px-3 py-2 text-sm text-warn-fg">
      <p>{text}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={onConfirm} disabled={pending} className={BUTTON_PRIMARY_SM}>
          {confirmLabel}
        </button>
        <button type="button" onClick={onCancel} disabled={pending} className={BUTTON_GHOST}>
          Отмена
        </button>
      </div>
    </div>
  );
}
