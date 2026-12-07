-- Horarios: pasar de "primer turno / último turno" a "abre a las / cierra a las".
-- Un turno se ofrece si empieza en o después de open_time y TERMINA en o antes de close_time.
-- Para no cambiar los turnos que ya se ofrecen: close_time = last_slot_time + intervalo.
-- (08:00–20:00 con último turno a las 20:00 cada 60 min pasa a abrir 08:00 y cerrar 21:00).

-- business_hours ------------------------------------------------------------
ALTER TABLE public.business_hours DROP CONSTRAINT IF EXISTS business_hours_time_range;
ALTER TABLE public.business_hours RENAME COLUMN first_slot_time TO open_time;
ALTER TABLE public.business_hours RENAME COLUMN last_slot_time TO close_time;

UPDATE public.business_hours
   SET close_time = CASE
         WHEN close_time + make_interval(mins => slot_interval_minutes) < close_time THEN TIME '23:59'
         ELSE close_time + make_interval(mins => slot_interval_minutes)
       END;

ALTER TABLE public.business_hours ALTER COLUMN close_time SET DEFAULT '21:00';
ALTER TABLE public.business_hours
  ADD CONSTRAINT business_hours_time_range CHECK (NOT is_open OR close_time > open_time);

-- schedule_exceptions -------------------------------------------------------
ALTER TABLE public.schedule_exceptions DROP CONSTRAINT IF EXISTS schedule_exceptions_open_needs_times;
ALTER TABLE public.schedule_exceptions RENAME COLUMN first_slot_time TO open_time;
ALTER TABLE public.schedule_exceptions RENAME COLUMN last_slot_time TO close_time;

UPDATE public.schedule_exceptions
   SET close_time = CASE
         WHEN close_time + make_interval(mins => slot_interval_minutes) < close_time THEN TIME '23:59'
         ELSE close_time + make_interval(mins => slot_interval_minutes)
       END
 WHERE is_open AND close_time IS NOT NULL AND slot_interval_minutes IS NOT NULL;

ALTER TABLE public.schedule_exceptions
  ADD CONSTRAINT schedule_exceptions_open_needs_times CHECK (
    NOT is_open OR (
      open_time IS NOT NULL
      AND close_time IS NOT NULL
      AND slot_interval_minutes IS NOT NULL
      AND close_time > open_time
    )
  );

-- Validación de reservas con la nueva regla ---------------------------------
CREATE OR REPLACE FUNCTION public.validate_reservation_slot()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_is_open BOOLEAN;
  v_open TIME;
  v_close TIME;
  v_interval INTEGER;
  v_found BOOLEAN := false;
  v_from_open INTEGER;
  v_to_close INTEGER;
BEGIN
  -- Los usuarios autenticados (admin) pueden cargar turnos fuera de grilla.
  IF auth.uid() IS NOT NULL THEN
    RETURN NEW;
  END IF;

  SELECT is_open, open_time, close_time, slot_interval_minutes
    INTO v_is_open, v_open, v_close, v_interval
    FROM public.schedule_exceptions
   WHERE exception_date = NEW.reservation_date;
  v_found := FOUND;

  IF NOT v_found THEN
    SELECT is_open, open_time, close_time, slot_interval_minutes
      INTO v_is_open, v_open, v_close, v_interval
      FROM public.business_hours
     WHERE weekday = EXTRACT(DOW FROM NEW.reservation_date)::SMALLINT;
    v_found := FOUND;
  END IF;

  IF NOT v_found THEN
    RETURN NEW; -- sin configuración: no se restringe
  END IF;

  IF NOT v_is_open THEN
    RAISE EXCEPTION 'La barbería está cerrada ese día' USING ERRCODE = 'check_violation';
  END IF;

  v_from_open := (EXTRACT(EPOCH FROM NEW.reservation_time) - EXTRACT(EPOCH FROM v_open))::INTEGER / 60;
  v_to_close  := (EXTRACT(EPOCH FROM v_close) - EXTRACT(EPOCH FROM NEW.reservation_time))::INTEGER / 60;

  IF v_from_open < 0 OR v_to_close < v_interval OR v_from_open % v_interval <> 0 THEN
    RAISE EXCEPTION 'Ese horario no está disponible para reservas' USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_reservation_slot ON public.reservations;
CREATE TRIGGER validate_reservation_slot
  BEFORE INSERT ON public.reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_reservation_slot();
