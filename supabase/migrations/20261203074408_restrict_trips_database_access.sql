-- Restrict the Trips database objects to the application's server role.
-- This single statement is atomic, including the privilege checks.
DO $migration$
DECLARE
  object_name text;
  external_role text;
  operation text;
BEGIN
  PERFORM set_config('lock_timeout', '1s', true);

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls)
    OR NOT has_schema_privilege('service_role', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'The server role cannot use the Trips schema with row security enabled';
  END IF;

  LOCK TABLE
    public.car_repairs,
    public.cars,
    public.driver_link_codes,
    public.driver_unavailability,
    public.drivers,
    public.employee_roles,
    public.employees,
    public.notifications,
    public.odometer_readings,
    public.teams_conversations,
    public.telegram_link_attempts,
    public.trip_events,
    public.trip_participants,
    public.trips
  IN ACCESS EXCLUSIVE MODE NOWAIT;

  REVOKE ALL PRIVILEGES ON TABLE
    public.car_repairs,
    public.cars,
    public.driver_link_codes,
    public.driver_unavailability,
    public.drivers,
    public.employee_roles,
    public.employees,
    public.notifications,
    public.odometer_readings,
    public.teams_conversations,
    public.telegram_link_attempts,
    public.trip_events,
    public.trip_participants,
    public.trips,
    public.v_cars,
    public.v_drivers
  FROM PUBLIC, anon, authenticated;

  REVOKE ALL PRIVILEGES ON SEQUENCE
    public.notifications_id_seq,
    public.trip_events_id_seq,
    public.trips_id_seq
  FROM PUBLIC, anon, authenticated;

  REVOKE EXECUTE ON FUNCTION
    public.fn_booking_buffer(),
    public.fn_trips_booking_during(),
    public.require_car_odometer()
  FROM PUBLIC, anon, authenticated;

  FOREACH object_name IN ARRAY ARRAY['car_repairs', 'cars', 'driver_link_codes', 'driver_unavailability', 'drivers', 'employee_roles', 'employees', 'notifications', 'odometer_readings', 'teams_conversations', 'telegram_link_attempts', 'trip_events', 'trip_participants', 'trips']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', object_name);
    IF NOT EXISTS (SELECT 1 FROM pg_class
      WHERE oid = to_regclass('public.' || object_name) AND relrowsecurity) THEN
      RAISE EXCEPTION 'Row security is not enabled for %', object_name;
    END IF;
  END LOOP;

  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL PRIVILEGES ON TABLES FROM PUBLIC, anon, authenticated;
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL PRIVILEGES ON SEQUENCES FROM PUBLIC, anon, authenticated;
  -- PostgreSQL grants EXECUTE on new functions to PUBLIC globally by default.
  -- Each new Trips function migration must revoke that grant on the function.
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

  IF EXISTS (
    SELECT 1
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    JOIN pg_roles g ON g.oid = a.grantee
    WHERE n.nspname = 'public'
      AND pg_get_userbyid(d.defaclrole) = 'postgres'
      AND d.defaclobjtype IN ('r', 'S', 'f')
      AND g.rolname IN ('anon', 'authenticated')
  ) THEN
    RAISE EXCEPTION 'External roles still have explicit default privileges in public';
  END IF;

  -- Check the server role before the changes can commit.
  FOREACH object_name IN ARRAY ARRAY['car_repairs', 'cars', 'driver_link_codes', 'driver_unavailability', 'drivers', 'employee_roles', 'employees', 'notifications', 'odometer_readings', 'teams_conversations', 'telegram_link_attempts', 'trip_events', 'trip_participants', 'trips']
  LOOP
    FOREACH operation IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']
    LOOP
      IF NOT has_table_privilege('service_role', 'public.' || object_name, operation) THEN
        RAISE EXCEPTION 'Missing server privilege % for %', operation, object_name;
      END IF;
    END LOOP;
  END LOOP;

  FOREACH object_name IN ARRAY ARRAY['v_cars', 'v_drivers']
  LOOP
    IF NOT has_table_privilege('service_role', 'public.' || object_name, 'SELECT') THEN
      RAISE EXCEPTION 'Missing server read access for %', object_name;
    END IF;
  END LOOP;

  FOREACH object_name IN ARRAY ARRAY['notifications_id_seq', 'trip_events_id_seq', 'trips_id_seq']
  LOOP
    IF NOT has_sequence_privilege('service_role', 'public.' || object_name, 'USAGE') THEN
      RAISE EXCEPTION 'Missing server sequence access for %', object_name;
    END IF;
  END LOOP;

  FOREACH object_name IN ARRAY ARRAY['fn_booking_buffer', 'fn_trips_booking_during', 'require_car_odometer']
  LOOP
    IF NOT has_function_privilege('service_role', 'public.' || object_name || '()', 'EXECUTE') THEN
      RAISE EXCEPTION 'Missing server function access for %', object_name;
    END IF;
  END LOOP;

  -- A grant through another role or on an individual column must also fail this check.
  FOREACH external_role IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    FOREACH object_name IN ARRAY ARRAY['car_repairs', 'cars', 'driver_link_codes', 'driver_unavailability', 'drivers', 'employee_roles', 'employees', 'notifications', 'odometer_readings', 'teams_conversations', 'telegram_link_attempts', 'trip_events', 'trip_participants', 'trips', 'v_cars', 'v_drivers']
    LOOP
      IF has_table_privilege(external_role, 'public.' || object_name,
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN')
        OR has_any_column_privilege(external_role, 'public.' || object_name,
          'SELECT, INSERT, UPDATE, REFERENCES') THEN
        RAISE EXCEPTION 'Unexpected access for % to %', external_role, object_name;
      END IF;
    END LOOP;

    FOREACH object_name IN ARRAY ARRAY['notifications_id_seq', 'trip_events_id_seq', 'trips_id_seq']
    LOOP
      IF has_sequence_privilege(external_role, 'public.' || object_name, 'USAGE, SELECT, UPDATE') THEN
        RAISE EXCEPTION 'Unexpected sequence access for % to %', external_role, object_name;
      END IF;
    END LOOP;

    FOREACH object_name IN ARRAY ARRAY['fn_booking_buffer', 'fn_trips_booking_during', 'require_car_odometer']
    LOOP
      IF has_function_privilege(external_role, 'public.' || object_name || '()', 'EXECUTE') THEN
        RAISE EXCEPTION 'Unexpected function access for % to %', external_role, object_name;
      END IF;
    END LOOP;
  END LOOP;
END;
$migration$;
