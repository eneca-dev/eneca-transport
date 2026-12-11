-- Пробег без поездки вносится текущим показанием одометра, а не «+N км»
-- (решение 10.12, вторая половина дня): АХО смотрит на одометр, а прибавку
-- считает база.
--
-- Разницу считает функция под блокировкой машины, а не экран: показание на
-- экране могло устареть — рецепция в ту же минуту приняла поездку, — и
-- прибавка, посчитанная от старого значения, легла бы поверх нового.
--
-- Действующий код production эту функцию не вызывает (она пришла вместе с
-- неразвёрнутыми правками), поэтому прежнюю подпись можно убрать сразу.

begin;

set local lock_timeout = '2s';

drop function public.add_car_mileage(uuid, uuid, integer, text, boolean, date);

create function public.add_car_mileage(
  p_car uuid, p_actor uuid, p_odometer_km integer, p_note text, p_finish_repair boolean, p_today date
) returns jsonb language plpgsql set search_path = '' as $$
declare
  car_row public.cars%rowtype;
  current_repair uuid;
  added integer := 0;
begin
  -- Пустое показание допустимо только при снятии с ремонта: машина своим
  -- ходом не ездила, одометр прежний.
  if p_odometer_km is not null and (p_odometer_km < 0 or p_odometer_km > 10000000) then
    return jsonb_build_object('status', 'bad_km');
  end if;

  -- Порядок блокировок как при выдаче и приёме: сначала машина.
  select * into car_row from public.cars where id = p_car for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;

  if p_odometer_km is not null then
    if car_row.odometer_km is null then
      return jsonb_build_object('status', 'no_odometer');
    end if;
    if p_odometer_km < car_row.odometer_km then
      return jsonb_build_object('status', 'below_current', 'odometer_km', car_row.odometer_km);
    end if;
    added := p_odometer_km - car_row.odometer_km;
    if added > 100000 then
      return jsonb_build_object('status', 'bad_km');
    end if;
  end if;

  if added > 0 and exists (
    select 1 from public.trips where car_id = p_car and status = 'in_trip'
  ) then
    return jsonb_build_object('status', 'car_in_trip');
  end if;

  -- «Добавить пробег» без изменения показания — нечего записывать.
  if added = 0 and not p_finish_repair then
    return jsonb_build_object('status', 'unchanged', 'odometer_km', car_row.odometer_km);
  end if;

  select id into current_repair from public.car_repairs
  where car_id = p_car and since <= p_today and (until is null or until >= p_today)
  order by since desc limit 1
  for update;

  if p_finish_repair and current_repair is not null then
    update public.car_repairs set until = p_today where id = current_repair;
  end if;

  if added > 0 then
    update public.cars set odometer_km = p_odometer_km, updated_at = now() where id = p_car;
    insert into public.odometer_readings
      (trip_id, car_id, kind, value_km, previous_value_km, reason, entered_by_employee, repair_id)
    values
      (null, p_car, 'repair', p_odometer_km, car_row.odometer_km, nullif(btrim(p_note), ''), p_actor, current_repair);
  end if;

  return jsonb_build_object(
    'status', 'ok',
    'odometer_km', car_row.odometer_km + added,
    'added_km', added,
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
