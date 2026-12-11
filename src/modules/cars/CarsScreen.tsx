'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Plus } from 'lucide-react';

import { BUTTON_PRIMARY_SM } from '@/components/controls';
import { useNavCounts } from '@/components/NavCounts';
import { useTeamsAuth } from '@/components/TeamsAuth';

import {
  addCarMileage,
  cancelPlannedRepair,
  changeRepairTerm,
  createCar,
  decideCarRemark,
  finishRepair,
  loadCars,
  startRepair,
  updateCar,
} from './actions';
import { CarForm } from './CarForm';
import { CarRow } from './CarRow';
import { MileageForm } from './MileageForm';
import { RepairForm } from './RepairForm';

import type { ReactNode } from 'react';
import type { ActionResult } from '@/lib/types';
import type { CarInput, MileageInput, RepairInput } from './actions';
import type { Car, CarRepair } from './queries';

/** Форма под строкой машины: какая и для какой машины открыта. */
type Panel =
  | { kind: 'edit' | 'repair' | 'finish' | 'mileage'; car: Car }
  | { kind: 'term'; car: Car; repair: CarRepair };

/** Э8 «Машины». Справочник ведёт АХО. */
export function CarsScreen() {
  const { getToken } = useTeamsAuth();
  const { refresh } = useNavCounts();

  const [cars, setCars] = useState<Car[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [pending, startTransition] = useTransition();

  /** Открытая форма всегда одна: иначе непонятно, что сохранится. */
  function closeForms() {
    setAdding(false);
    setPanel(null);
  }

  function open(next: Panel) {
    closeForms();
    setPanel(next);
  }

  /** Все действия возвращают новый список: экран не расходится с базой. */
  const run = useCallback(
    (action: (token: string) => Promise<ActionResult<Car[]>>, onDone?: () => void) => {
      startTransition(async () => {
        try {
          const result = await action(await getToken());
          if (result.success) {
            setCars(result.data);
            setError(null);
            onDone?.();
          } else {
            setError(result.error);
          }
        } catch {
          setError('Не удалось связаться с сервером. Попробуйте ещё раз.');
        }
      });
    },
    [getToken],
  );

  useEffect(() => {
    run((token) => loadCars(token));
  }, [run]);

  // Переход из календаря (клик по ремонту) добавляет ?car=<id> — прокручиваем
  // к этой машине, иначе её ищут глазами в длинном списке.
  useEffect(() => {
    if (!cars) return;
    const carId = new URLSearchParams(window.location.search).get('car');
    if (!carId) return;
    document.getElementById(`car-${carId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [cars]);

  function handleCreate(input: CarInput) {
    run((token) => createCar(token, input), () => setAdding(false));
  }

  const closePanel = () => setPanel(null);

  /** Форма под строкой машины — та, что открыта сейчас. */
  function panelFor(car: Car): ReactNode {
    if (panel?.car.id !== car.id) return null;
    const carLabel = `${car.model} ${car.plate}`;

    switch (panel.kind) {
      case 'edit':
        return (
          <CarForm
            car={car}
            pending={pending}
            onSubmit={(input) => run((token) => updateCar(token, car.id, input), closePanel)}
            onCancel={closePanel}
          />
        );
      case 'repair':
        return (
          <RepairForm
            car={car}
            pending={pending}
            onSubmit={(input: RepairInput) =>
              run((token) => startRepair(token, car.id, input), closePanel)
            }
            onCancel={closePanel}
          />
        );
      case 'term':
        return (
          <RepairForm
            car={car}
            repair={panel.repair}
            pending={pending}
            onSubmit={(input) =>
              run((token) => changeRepairTerm(token, panel.repair.id, input), closePanel)
            }
            onCancel={closePanel}
          />
        );
      case 'finish':
      case 'mileage':
        return (
          <MileageForm
            carLabel={carLabel}
            odometerKm={car.odometerKm}
            mode={panel.kind === 'finish' ? 'finish' : 'add'}
            pending={pending}
            onSubmit={(input: MileageInput) =>
              run(
                (token) =>
                  panel.kind === 'finish'
                    ? finishRepair(token, car.id, input)
                    : addCarMileage(token, car.id, input),
                closePanel,
              )
            }
            onCancel={closePanel}
          />
        );
    }
  }

  return (
    <section>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">Машины</h1>
        {!adding && (
          <button
            type="button"
            onClick={() => {
              closeForms();
              setAdding(true);
            }}
            className={BUTTON_PRIMARY_SM}
          >
            <Plus className="size-4" aria-hidden />
            Добавить
          </button>
        )}
      </div>

      {error && (
        <p className="mb-4 rounded-md border border-bad-line bg-bad px-4 py-3 text-sm text-bad-fg">
          {error}
        </p>
      )}

      {adding && (
        <div className="mb-4">
          <CarForm pending={pending} onSubmit={handleCreate} onCancel={() => setAdding(false)} />
        </div>
      )}

      {cars === null && !error && <p className="text-sm text-fg-soft">Загрузка…</p>}

      {cars?.length === 0 && !adding && (
        <p className="rounded-lg border border-dashed border-line-strong p-6 text-center text-sm text-fg-soft">
          Справочник пуст. Добавьте первую машину — нужны номер, модель и текущий одометр.
        </p>
      )}

      {cars && cars.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {cars.map((car) => {
            const form = panelFor(car);

            if (form) {
              return (
                <li key={car.id} id={`car-${car.id}`} className="p-4">
                  {form}
                </li>
              );
            }

            return (
              <CarRow
                key={car.id}
                id={`car-${car.id}`}
                car={car}
                pending={pending}
                onEdit={() => open({ kind: 'edit', car })}
                onStartRepair={() => open({ kind: 'repair', car })}
                onFinishRepair={() => open({ kind: 'finish', car })}
                onChangeTerm={(repair) => open({ kind: 'term', car, repair })}
                onAddMileage={() => open({ kind: 'mileage', car })}
                onCancelPlanned={(repairId) => run((token) => cancelPlannedRepair(token, repairId))}
                onDecideRemark={(tripId, decision) =>
                  run((token) => decideCarRemark(token, tripId, decision), refresh)
                }
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}
