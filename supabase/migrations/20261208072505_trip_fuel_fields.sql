-- Заправка при возврате: литры и место, как в бумажном журнале выездов.
-- Оба поля необязательные, запись делается при возврате (submitReturn / Т5),
-- а не при выдаче ключей.
alter table public.trips
  add column fuel_liters numeric(6, 1) check (fuel_liters is null or fuel_liters >= 0),
  add column fuel_place text;
