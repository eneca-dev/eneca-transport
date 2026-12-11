-- Рецепция: отмена ошибочной выдачи и ошибочного приёма ключей (решение 10.12).
--
-- Обе операции меняют поездку и машину вместе, поэтому это функции в базе, а
-- не два запроса из приложения: оборванный посередине откат оставил бы
-- поездку «в пути» при одометре машины от закрытой поездки или наоборот.
--
-- Только новые функции. Таблицы, триггеры и ограничения не меняются, поэтому
-- код, который сейчас работает на production, их не замечает.

begin;

set local lock_timeout = '2s';

-- Отменить выдачу ключей: заявка возвращается в состояние до выдачи.
--
-- Доступно в любой момент, пока поездка в пути. Если данные возврата уже
-- вносили, они стираются вместе с выдачей: поездки, к которой они относились,
-- не было. Прежние значения остаются в журнале поездки.
--
-- Статус до выдачи восстанавливается по отметке документов: ключи выдаются
-- только с готовыми документами, а после выдачи заявку менять нельзя, так что
-- отметка та же, что была в момент выдачи.
create function public.undo_keys_issue(p_trip_id bigint, p_actor uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  trip public.trips%rowtype;
  next_status public.trip_status;
  entered_employee uuid;
  entered_driver uuid;
begin
  -- Порядок блокировок как при бронировании и приёме: машина, затем поездка.
  perform 1 from public.cars
  where id = (select car_id from public.trips where id = p_trip_id)
  for update;

  select * into trip from public.trips where id = p_trip_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if trip.status <> 'in_trip' then
    return jsonb_build_object(
      'status', case when trip.status = 'closed' then 'closed' else 'not_issued' end
    );
  end if;

  next_status := case
    when trip.docs_ready_at is not null and not trip.docs_recheck_required then 'docs_ready'
    else 'booked'
  end;

  -- Заявка снова становится бронью, и триггер trg_trips_resource_availability
  -- проверяет машину и водителя заново. Машину могли за это время поставить
  -- в ремонт или вывести из справочника, водителя — отметить недоступным или
  -- деактивировать. Тогда отказ кодом P0001, и приложение объяснит причину.
  update public.trips set
    status = next_status,
    keys_issued_at = null,
    keys_issued_by = null,
    odometer_start_km = null,
    odometer_end_km = null,
    condition_ok = null,
    return_note = null,
    fuel_liters = null,
    fuel_place = null,
    updated_at = now()
  where id = trip.id;

  -- Кто вносил данные возврата — в журнал до удаления строк истории.
  select r.entered_by_employee, r.entered_by_driver
  into entered_employee, entered_driver
  from public.odometer_readings r
  where r.trip_id = trip.id and r.kind = 'return'
  order by r.created_at desc
  limit 1;

  delete from public.odometer_readings where trip_id = trip.id and kind = 'return';

  -- Освободить ключи защиты от повтора у сообщений этой выдачи: «Хорошей
  -- поездки», просьб внести возврат и замечания при возврате. Иначе при
  -- повторной выдаче они не уйдут — ключ «K7:trip:N» уже занят. Записи
  -- остаются в журнале отправок.
  update public.notifications
  set dedupe_key = dedupe_key || ':undone:' || id
  where trip_id = trip.id and template in ('K7', 'K8', 'K10', 'K18')
    and dedupe_key is not null and dedupe_key not like '%:undone:%';

  insert into public.trip_events (trip_id, kind, payload, actor_employee)
  values (trip.id, 'keys_issue_undone', jsonb_build_object(
    'keys_issued_at', trip.keys_issued_at,
    'keys_issued_by', trip.keys_issued_by,
    'odometer_start_km', trip.odometer_start_km,
    'odometer_end_km', trip.odometer_end_km,
    'condition_ok', trip.condition_ok,
    'return_note', trip.return_note,
    'fuel_liters', trip.fuel_liters,
    'fuel_place', trip.fuel_place,
    'return_entered_by_employee', entered_employee,
    'return_entered_by_driver', entered_driver
  ), p_actor);

  return jsonb_build_object('status', 'undone', 'trip_status', next_status);
end;
$$;

-- Отменить приём ключей: поездка снова в пути, одометр машины — прежний.
--
-- Данные возврата остаются: чаще всего ключи приняли не у той поездки или
-- раньше времени, а сами цифры верны. Неверные цифры исправляет тот, кто их
-- внёс, или АХО после закрытия.
--
-- Отказывает, когда откат порвал бы цепочку показаний одометра:
-- - машину после этой поездки уже выдавали — её показание стало началом
--   чужой поездки;
-- - после приёма показание машины меняли: исправление, пробег вне поездки
--   или правка в справочнике.
-- И когда освободившийся остаток брони успели занять: две действующие брони
-- пересечься не могут, ограничение trips_car_no_overlap откажет.
create function public.undo_trip_close(p_trip_id bigint, p_actor uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  trip public.trips%rowtype;
  car_km integer;
  conflict text;
begin
  perform 1 from public.cars
  where id = (select car_id from public.trips where id = p_trip_id)
  for update;

  select * into trip from public.trips where id = p_trip_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if trip.status <> 'closed' or trip.keys_returned_at is null then
    return jsonb_build_object('status', 'not_closed');
  end if;
  if trip.odometer_start_km is null then
    return jsonb_build_object('status', 'no_start_odometer');
  end if;

  if trip.car_id is not null then
    if exists (
      select 1 from public.trips other
      where other.car_id = trip.car_id and other.id <> trip.id
        and other.keys_issued_at is not null
        and other.keys_issued_at >= trip.keys_returned_at
    ) then
      return jsonb_build_object('status', 'car_issued_after');
    end if;

    -- Собственные строки возврата этой поездки не в счёт: они пишутся до
    -- приёма, но по часам базы, а closed_at — по часам приложения, и при
    -- расхождении часов проверка ложно отказала бы.
    select odometer_km into car_km from public.cars where id = trip.car_id;
    if car_km is distinct from trip.odometer_end_km or exists (
      select 1 from public.odometer_readings r
      where r.car_id = trip.car_id and r.created_at > trip.closed_at
        and not (r.trip_id = trip.id and r.kind = 'return')
    ) then
      return jsonb_build_object('status', 'odometer_changed_after');
    end if;
  end if;

  update public.trips set
    status = 'in_trip',
    keys_returned_at = null,
    keys_returned_by = null,
    closed_at = null,
    updated_at = now()
  where id = trip.id;

  if trip.car_id is not null then
    update public.cars set odometer_km = trip.odometer_start_km, updated_at = now()
    where id = trip.car_id;
  end if;

  -- «Поездка закрыта» должна уйти снова, когда ключи примут ещё раз.
  update public.notifications
  set dedupe_key = dedupe_key || ':undone:' || id
  where trip_id = trip.id and template = 'K9'
    and dedupe_key is not null and dedupe_key not like '%:undone:%';

  insert into public.trip_events (trip_id, kind, payload, actor_employee)
  values (trip.id, 'close_undone', jsonb_build_object(
    'closed_at', trip.closed_at,
    'keys_returned_by', trip.keys_returned_by,
    'odometer_end_km', trip.odometer_end_km,
    'car_odometer_km', trip.odometer_start_km
  ), p_actor);

  return jsonb_build_object('status', 'undone');
exception
  -- Изменения этого вызова откатываются целиком: поездка остаётся закрытой.
  -- Занятой может оказаться и машина, и водитель — различаем по ограничению.
  when exclusion_violation then
    get stacked diagnostics conflict = constraint_name;
    return jsonb_build_object(
      'status',
      case when conflict = 'trips_driver_no_overlap' then 'driver_conflict' else 'booking_conflict' end
    );
end;
$$;

revoke execute on function public.undo_keys_issue(bigint, uuid), public.undo_trip_close(bigint, uuid)
from public, anon, authenticated;

grant execute on function public.undo_keys_issue(bigint, uuid), public.undo_trip_close(bigint, uuid)
to service_role;

notify pgrst, 'reload schema';

commit;
