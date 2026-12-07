begin;

set local lock_timeout = '2s';

-- Этот существующий триггер вызывает fn_booking_buffer без имени схемы.
alter function public.fn_trips_booking_during() set search_path = pg_catalog, public;

alter table public.trips add column docs_revision integer not null default 1;
alter table public.notifications add column retry_delivery jsonb;
create index notifications_pending_retry_idx on public.notifications (send_after, id)
where retry_delivery is not null;

create function public.bump_trip_docs_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if row(new.starts_at, new.ends_at, new.route, new.contract, new.purpose,
         new.car_id, new.driver_id, new.needs_driver)
     is distinct from
     row(old.starts_at, old.ends_at, old.route, old.contract, old.purpose,
         old.car_id, old.driver_id, old.needs_driver) then
    new.docs_revision := old.docs_revision + 1;
    new.docs_recheck_required := true;
  end if;
  return new;
end;
$$;

create trigger trg_trips_docs_revision before update on public.trips
for each row execute function public.bump_trip_docs_revision();

-- A repair or an absence can still be entered after a booking. Both writes
-- lock the resource so the booking decision always sees the first committed change.
create function public.lock_availability_resource() returns trigger
language plpgsql set search_path = '' as $$
declare
  previous_id uuid;
  next_id uuid;
begin
  if tg_table_name = 'car_repairs' then
    if tg_op <> 'INSERT' then previous_id := old.car_id; end if;
    if tg_op <> 'DELETE' then next_id := new.car_id; end if;
    perform 1 from public.cars where id in (previous_id, next_id) order by id for update;
  else
    if tg_op <> 'INSERT' then previous_id := old.driver_id; end if;
    if tg_op <> 'DELETE' then next_id := new.driver_id; end if;
    perform 1 from public.drivers where id in (previous_id, next_id) order by id for update;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create trigger trg_repairs_lock_resource before insert or update or delete on public.car_repairs
for each row execute function public.lock_availability_resource();
create trigger trg_unavailability_lock_resource before insert or update or delete on public.driver_unavailability
for each row execute function public.lock_availability_resource();

create function public.ensure_trip_resources_available() returns trigger
language plpgsql set search_path = '' as $$
declare
  first_day date := (new.starts_at at time zone 'Europe/Minsk')::date;
  last_day date := (new.ends_at at time zone 'Europe/Minsk')::date;
  check_car boolean := true;
  check_driver boolean := true;
begin
  if new.status not in ('booked', 'docs_ready') then return new; end if;
  if tg_op = 'UPDATE' then
    check_car := old.status not in ('booked', 'docs_ready') or row(new.car_id, new.starts_at, new.ends_at) is distinct from
                 row(old.car_id, old.starts_at, old.ends_at);
    check_driver := old.status not in ('booked', 'docs_ready') or row(new.driver_id, new.starts_at, new.ends_at) is distinct from
                    row(old.driver_id, old.starts_at, old.ends_at);
  end if;

  if check_car and new.car_id is not null then
    perform 1 from public.cars where id = new.car_id and is_active for update;
    if not found or exists (
      select 1 from public.car_repairs where car_id = new.car_id
      and since <= last_day and (until is null or until >= first_day)
    ) then
      raise exception 'trip_car_unavailable' using errcode = 'P0001';
    end if;
  end if;
  if check_driver and new.driver_id is not null then
    perform 1 from public.drivers where id = new.driver_id and is_active for update;
    if not found or exists (
      select 1 from public.driver_unavailability where driver_id = new.driver_id
      and since <= last_day and until >= first_day
    ) then
      raise exception 'trip_driver_unavailable' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_trips_resource_availability
before insert or update of status, car_id, driver_id, starts_at, ends_at on public.trips
for each row execute function public.ensure_trip_resources_available();

create function public.save_trip_details(
  p_trip_id bigint, p_actor uuid, p_revision integer,
  p_route text, p_contract text, p_purpose text, p_participants uuid[], p_changes jsonb
) returns boolean language plpgsql set search_path = '' as $$
begin
  update public.trips
  set route = p_route, contract = p_contract, purpose = p_purpose,
      docs_recheck_required = true, docs_revision = docs_revision + 1, updated_at = now()
  where id = p_trip_id and docs_revision = p_revision
    and status in ('booked', 'docs_ready') and keys_issued_at is null;
  if not found then return false; end if;

  if p_participants is not null then
    delete from public.trip_participants
    where trip_id = p_trip_id and employee_id <> all(p_participants);
    insert into public.trip_participants (trip_id, employee_id)
    select p_trip_id, id from unnest(p_participants) as person(id)
    on conflict (trip_id, employee_id) do nothing;
  end if;
  insert into public.trip_events (trip_id, kind, payload, actor_employee)
  values (p_trip_id, 'trip_edited', jsonb_build_object('changes', p_changes), p_actor);
  return true;
end;
$$;

create function public.close_trip_with_odometer(p_trip_id bigint, p_actor uuid, p_now timestamptz)
returns boolean language plpgsql set search_path = '' as $$
declare
  trip public.trips%rowtype;
begin
  -- Сохраняем порядок блокировок как при бронировании: машина, затем поездка.
  perform 1 from public.cars where id = (select car_id from public.trips where id = p_trip_id)
  for update;
  update public.trips
  set status = 'closed', keys_returned_at = p_now, keys_returned_by = p_actor,
      closed_at = p_now, updated_at = p_now
  where id = p_trip_id and status = 'in_trip' and odometer_end_km is not null
  returning * into trip;
  if not found then return false; end if;

  if trip.car_id is not null then
    update public.cars set odometer_km = trip.odometer_end_km, updated_at = p_now
    where id = trip.car_id;
    if not found then raise exception 'trip_car_not_found'; end if;
  end if;
  insert into public.trip_events (trip_id, kind, payload, actor_employee)
  values (trip.id, 'closed', jsonb_build_object(
    'odometer_end_km', trip.odometer_end_km, 'planned_return_at', trip.ends_at,
    'late_by_minutes', greatest(0, round(extract(epoch from (p_now - trip.ends_at)) / 60))
  ), p_actor);
  return true;
end;
$$;

create function public.complete_driver_return(p_trip_id bigint, p_driver uuid, p_note text)
returns boolean language plpgsql set search_path = '' as $$
declare
  trip public.trips%rowtype;
begin
  select * into trip from public.trips
  where id = p_trip_id and status = 'in_trip' and driver_id = p_driver
    and odometer_end_km is not null and condition_ok is not null for update;
  if not found then return false; end if;
  if (trip.condition_ok is false and nullif(p_note, '') is null) or exists (
    select 1 from public.trip_events where trip_id = trip.id and kind = 'driver_return_completed'
  ) then return false; end if;

  update public.trips set return_note = nullif(p_note, ''), updated_at = now() where id = trip.id;
  insert into public.trip_events (trip_id, kind, payload, actor_driver)
  values (trip.id, 'driver_return_completed', jsonb_build_object(
    'has_note', nullif(p_note, '') is not null, 'condition_ok', trip.condition_ok
  ), p_driver);
  return true;
end;
$$;

create function public.remove_aho_role(p_employee uuid) returns boolean
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(15431, 1);
  if exists (
    select 1 from public.employee_roles r join public.employees e on e.id = r.employee_id
    where r.role = 'aho' and e.is_active and e.id = p_employee
  ) and not exists (
    select 1 from public.employee_roles r join public.employees e on e.id = r.employee_id
    where r.role = 'aho' and e.is_active and e.id <> p_employee
  ) then return false; end if;

  delete from public.employee_roles where employee_id = p_employee and role = 'aho';
  return true;
end;
$$;

create function public.bind_telegram_driver(
  p_chat bigint, p_code text, p_username text, p_display_name text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  current_time_at timestamptz;
  attempts public.telegram_link_attempts%rowtype;
  linked_driver uuid;
  driver_name text;
begin
  perform pg_advisory_xact_lock(15432, hashint8(p_chat));
  current_time_at := clock_timestamp();
  select * into attempts from public.telegram_link_attempts where chat_id = p_chat;

  if attempts.window_started_at > current_time_at - interval '1 hour'
    and attempts.failed_count >= 5 then
    return jsonb_build_object('status', 'blocked');
  end if;

  update public.driver_link_codes as c set used_at = current_time_at
  where c.code = p_code and c.used_at is null and c.expires_at > current_time_at
    and exists (select 1 from public.drivers as d where d.id = c.driver_id and d.is_active)
  returning c.driver_id into linked_driver;
  if not found then
    insert into public.telegram_link_attempts (chat_id, failed_count, window_started_at, updated_at)
    values (p_chat, 1, current_time_at, current_time_at)
    on conflict (chat_id) do update set
      failed_count = case when telegram_link_attempts.window_started_at > current_time_at - interval '1 hour'
                     then telegram_link_attempts.failed_count + 1 else 1 end,
      window_started_at = case when telegram_link_attempts.window_started_at > current_time_at - interval '1 hour'
                           then telegram_link_attempts.window_started_at else current_time_at end,
      updated_at = current_time_at;
    return jsonb_build_object('status', 'invalid');
  end if;

  update public.drivers set telegram_chat_id = null, telegram_linked_at = null,
    telegram_username = null, telegram_display_name = null
  where telegram_chat_id = p_chat and id <> linked_driver;
  update public.drivers set telegram_chat_id = p_chat, telegram_linked_at = current_time_at,
    telegram_username = p_username, telegram_display_name = p_display_name, updated_at = current_time_at
  where id = linked_driver and is_active returning full_name into driver_name;
  if not found then raise exception 'inactive_telegram_driver'; end if;
  delete from public.telegram_link_attempts where chat_id = p_chat;
  return jsonb_build_object('status', 'linked', 'name', driver_name);
end;
$$;

revoke execute on function public.bump_trip_docs_revision(), public.lock_availability_resource(),
  public.ensure_trip_resources_available(), public.save_trip_details(bigint, uuid, integer, text, text, text, uuid[], jsonb),
  public.close_trip_with_odometer(bigint, uuid, timestamptz), public.complete_driver_return(bigint, uuid, text),
  public.remove_aho_role(uuid), public.bind_telegram_driver(bigint, text, text, text)
from public, anon, authenticated;

grant execute on function public.save_trip_details(bigint, uuid, integer, text, text, text, uuid[], jsonb),
  public.close_trip_with_odometer(bigint, uuid, timestamptz), public.complete_driver_return(bigint, uuid, text),
  public.remove_aho_role(uuid), public.bind_telegram_driver(bigint, text, text, text)
to service_role;

notify pgrst, 'reload schema';

commit;
