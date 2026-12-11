-- «Минск или область» и «Сам не еду» (решение 10.12).
--
-- needs_documents: поездке нужны документы финотдела. По Минску — нет: заявка
-- идёт сразу на рецепцию, ключи выдаются без отметки «Документы готовы».
-- author_travels: автор едет сам. Рецепция и АХО бронируют машины для других,
-- и тогда в документах и карточках автора среди едущих быть не должно.
--
-- Оба поля по умолчанию true: все существующие заявки остаются как были —
-- через финотдел и с автором среди едущих.

begin;

set local lock_timeout = '2s';

alter table public.trips
  add column needs_documents boolean not null default true,
  add column author_travels boolean not null default true;

-- Смена «Минск / область» и состава едущих меняет комплект документов:
-- финотдел должен проверить заявку заново.
create or replace function public.bump_trip_docs_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if row(new.starts_at, new.ends_at, new.route, new.contract, new.purpose,
         new.car_id, new.driver_id, new.needs_driver, new.needs_documents, new.author_travels)
     is distinct from
     row(old.starts_at, old.ends_at, old.route, old.contract, old.purpose,
         old.car_id, old.driver_id, old.needs_driver, old.needs_documents, old.author_travels) then
    new.docs_revision := old.docs_revision + 1;
    new.docs_recheck_required := true;
  end if;
  return new;
end;
$$;

-- Новая версия рядом со старой: прежний код на Vercel вызывает
-- save_trip_details до деплоя, и удалять её нельзя. Старая функция удаляется
-- отдельной миграцией после деплоя.
create function public.save_trip_details_v2(
  p_trip_id bigint, p_actor uuid, p_revision integer,
  p_route text, p_contract text, p_purpose text, p_participants uuid[],
  p_needs_documents boolean, p_author_travels boolean, p_changes jsonb
) returns boolean language plpgsql set search_path = '' as $$
begin
  update public.trips
  set route = p_route, contract = p_contract, purpose = p_purpose,
      needs_documents = p_needs_documents, author_travels = p_author_travels,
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

  -- Если автор не едет, ехать должен кто-то из участников. Состав
  -- проверяется после записи, поэтому откатывается вся правка целиком.
  if not p_author_travels and not exists (
    select 1 from public.trip_participants where trip_id = p_trip_id
  ) then
    raise exception 'trip_no_travelers' using errcode = 'P0001';
  end if;

  insert into public.trip_events (trip_id, kind, payload, actor_employee)
  values (p_trip_id, 'trip_edited', jsonb_build_object('changes', p_changes), p_actor);
  return true;
end;
$$;

revoke execute on function public.save_trip_details_v2(bigint, uuid, integer, text, text, text, uuid[], boolean, boolean, jsonb)
from public, anon, authenticated;
grant execute on function public.save_trip_details_v2(bigint, uuid, integer, text, text, text, uuid[], boolean, boolean, jsonb)
to service_role;

notify pgrst, 'reload schema';

commit;
