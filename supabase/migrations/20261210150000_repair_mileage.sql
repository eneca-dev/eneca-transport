-- Пробег после ремонта, «+N км» (решение 10.12).
--
-- Машина ездит в ремонт и обратно, и одометр растёт без поездки. Раньше эти
-- километры всплывали разницей у следующей поездки: её пробег выходил больше
-- настоящего. Теперь АХО вносит их отдельно — показанием вида `repair` без
-- поездки, со ссылкой на ремонт, если он был.

begin;

set local lock_timeout = '2s';

alter type public.odometer_entry_kind add value if not exists 'repair';

alter table public.odometer_readings
  alter column trip_id drop not null,
  add column repair_id uuid references public.car_repairs (id) on delete set null;

create index odometer_readings_repair_idx on public.odometer_readings (repair_id)
where repair_id is not null;

-- Показание без поездки бывает только у пробега после ремонта, а у возврата
-- и исправления поездка обязательна. Сравнение через text: новое значение
-- перечисления нельзя использовать в той же транзакции, где его добавили.
alter table public.odometer_readings
  add constraint odometer_readings_trip_by_kind
  check ((kind::text = 'repair') = (trip_id is null));

-- Прибавить пробег машине и, если просили, закрыть идущий ремонт — одной
-- транзакцией. Пока машина в поездке, пробег не вносится: её одометр сейчас
-- меняет поездка, и показание при возврате разошлось бы с внесённым.
create function public.add_car_mileage(
  p_car uuid, p_actor uuid, p_km integer, p_note text, p_finish_repair boolean, p_today date
) returns jsonb language plpgsql set search_path = '' as $$
declare
  car_row public.cars%rowtype;
  current_repair uuid;
  next_km integer;
begin
  if p_km is null or p_km < 0 or p_km > 100000 then
    return jsonb_build_object('status', 'bad_km');
  end if;

  -- Порядок блокировок как при выдаче и приёме: сначала машина.
  select * into car_row from public.cars where id = p_car for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if p_km > 0 and car_row.odometer_km is null then
    return jsonb_build_object('status', 'no_odometer');
  end if;
  if p_km > 0 and exists (
    select 1 from public.trips where car_id = p_car and status = 'in_trip'
  ) then
    return jsonb_build_object('status', 'car_in_trip');
  end if;

  select id into current_repair from public.car_repairs
  where car_id = p_car and since <= p_today and (until is null or until >= p_today)
  order by since desc limit 1
  for update;

  if p_finish_repair and current_repair is not null then
    update public.car_repairs set until = p_today where id = current_repair;
  end if;

  if p_km > 0 then
    next_km := car_row.odometer_km + p_km;
    update public.cars set odometer_km = next_km, updated_at = now() where id = p_car;
    insert into public.odometer_readings
      (trip_id, car_id, kind, value_km, previous_value_km, reason, entered_by_employee, repair_id)
    values
      (null, p_car, 'repair', next_km, car_row.odometer_km, nullif(btrim(p_note), ''), p_actor, current_repair);
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'odometer_km', coalesce(next_km, car_row.odometer_km),
    'repair_closed', p_finish_repair and current_repair is not null
  );
end;
$$;

revoke execute on function public.add_car_mileage(uuid, uuid, integer, text, boolean, date)
from public, anon, authenticated;
grant execute on function public.add_car_mileage(uuid, uuid, integer, text, boolean, date)
to service_role;

notify pgrst, 'reload schema';

commit;
