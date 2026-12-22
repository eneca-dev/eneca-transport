import Link from 'next/link';

import { CARD } from '@/components/controls';

import type { ReactNode } from 'react';

/**
 * «Как пользоваться» — одна памятка на один экран.
 *
 * Пишется для человека, который читать не будет: только то, чего на экране не
 * видно — куда идти и что нажать после поездки. Как заполнять поля, не
 * объясняем: всё подписано. Одна строка — одно действие (замечание 22.12:
 * прежняя инструкция «слишком много текста»).
 */

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand text-xs font-semibold text-brand-fg">
        {n}
      </span>
      <span className="pt-0.5">{children}</span>
    </li>
  );
}

export function HelpScreen() {
  return (
    <div className="max-w-xl">
      <h1 className="text-lg font-semibold">Как пользоваться</h1>

      <section className={`mt-4 ${CARD} p-4`}>
        <ol className="space-y-3 text-sm">
          <Step n={1}>
            <strong className="font-medium">«Новая поездка»</strong> → заполнить → выбрать машину →{' '}
            <strong className="font-medium">«Отправить»</strong>. Машина забронирована вами.
          </Step>
          <Step n={2}>
            Если поездка по области — ждите сообщения бота{' '}
            <strong className="font-medium">«Документы готовы»</strong>. По Минску документы не
            нужны.
          </Step>
          <Step n={3}>
            Ключи — на <strong className="font-medium">рецепции</strong>.
          </Step>
          <Step n={4}>
            Поездка без водителя: вернулись раньше срока — «Мои поездки» → поездка →{' '}
            <strong className="font-medium">«Оформить возврат»</strong>, или ждите напоминания от
            бота. Поездка с водителем — сдайте ключи на рецепцию.
          </Step>
        </ol>

        <ul className="mt-4 space-y-1 border-t border-line pt-3 text-sm text-fg-soft">
          <li>
            Нужной машины нет — загляните в{' '}
            <Link href="/calendar" className="underline underline-offset-2">
              календарь
            </Link>
            : там видно, кто её взял, можно договориться.
          </li>
          <li>Перенести или отменить — в карточке поездки, пока ключи не выданы.</li>
          <li>Вас добавили в чужую поездку — делать ничего не нужно, бот пришлёт детали.</li>
        </ul>
      </section>
    </div>
  );
}
