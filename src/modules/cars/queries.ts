import 'server-only';

import { getDb } from '@/config/supabase';
import { toMinskDate } from '@/modules/trips/booking';

import { listOpenRemarks } from './remarks';

import type { CarRemark } from './remarks';

/** Период ремонта. Пустой `until` — срок неизвестен, ремонт открытый. */
export interface CarRepair {
  id: string;
  since: string;
  until: string | null;
  note: string | null;
}

export interface Car {
  id: string;
  plate: string;
  model: string;
  odometerKm: number | null;
  comment: string | null;
  isActive: boolean;
  /** Ремонт идёт сегодня: сегодняшний день попал в период. */
  inRepair: boolean;
  /** Идущий ремонт — он же тот, который закрывает кнопка «Исправлено». */
  repair: CarRepair | null;
  /** Ближайший ремонт, который ещё не начался. */
  plannedRepair: CarRepair | null;
  /** Замечания и примечания из возвратов, которые АХО ещё не закрыла. */
  remarks: CarRemark[];
}

interface CarRow {
  id: string;
  plate: string;
  model: string;
  odometer_km: number | null;
  comment: string | null;
  is_active: boolean;
}

interface RepairRow {
  id: string;
  car_id: string;
  since: string;
  until: string | null;
  note: string | null;
}

/**
 * Справочник машин для Э8. Признак ремонта берётся из представления `v_cars`,
 * которое смотрит на открытый период в `car_repairs`: ремонт — это период, а
 * не поле статуса, иначе его не нарисовать в календаре Э6.
 */
export async function listCars(): Promise<Car[]> {
  const db = getDb();

  const { data: cars, error } = await db
    .from('v_cars')
    .select('id, plate, model, comment, odometer_km, is_active')
    .order('plate')
    .returns<CarRow[]>();

  if (error) {
    throw new Error(`Не удалось прочитать машины: ${error.message}`);
  }

  // Берутся идущие и будущие ремонты: прошедшие на справочник не влияют.
  // «В ремонте» считается по сегодняшнему минскому дню, а не по признаку
  // `in_repair` из представления: тот знает только про открытый срок, а
  // ремонт теперь бывает и с известной датой окончания.
  const today = toMinskDate(new Date());

  const { data: repairs, error: repairsError } = await db
    .from('car_repairs')
    .select('id, car_id, since, until, note')
    .or(`until.is.null,until.gte.${today}`)
    .order('since')
    .returns<RepairRow[]>();

  if (repairsError) {
    throw new Error(`Не удалось прочитать ремонты: ${repairsError.message}`);
  }

  const byCar = new Map<string, RepairRow[]>();
  for (const row of repairs ?? []) {
    byCar.set(row.car_id, [...(byCar.get(row.car_id) ?? []), row]);
  }

  const toRepair = (row: RepairRow): CarRepair => ({
    id: row.id,
    since: row.since,
    until: row.until,
    note: row.note,
  });

  const remarks = await listOpenRemarks();
  const remarksByCar = new Map<string, CarRemark[]>();
  for (const remark of remarks) {
    remarksByCar.set(remark.carId, [...(remarksByCar.get(remark.carId) ?? []), remark]);
  }

  return (cars ?? []).map((car) => {
    const rows = byCar.get(car.id) ?? [];
    const current = rows.find((row) => row.since <= today) ?? null;
    const planned = rows.find((row) => row.since > today) ?? null;

    return {
      id: car.id,
      plate: car.plate,
      model: car.model,
      odometerKm: car.odometer_km,
      comment: car.comment,
      isActive: car.is_active,
      inRepair: current !== null,
      repair: current ? toRepair(current) : null,
      plannedRepair: planned ? toRepair(planned) : null,
      remarks: remarksByCar.get(car.id) ?? [],
    };
  });
}
