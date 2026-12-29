CREATE OR REPLACE FUNCTION public.check_wholesale_year_end_2026()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  vacation constant daterange := daterange('2027-01-01', '2027-01-04', '[)');
begin
  if new.customer_type <> 'wholesale' then return new; end if;

  if (tg_op = 'INSERT' or new.requested_delivery_at is distinct from old.requested_delivery_at)
     and vacation @> (new.requested_delivery_at at time zone 'America/Bogota')::date then
    raise exception using errcode = 'PW001', message = 'No hay entregas mayoristas del 1 al 3 de enero. Volvemos el 4 de enero.';
  end if;

  if vacation @> (clock_timestamp() at time zone 'America/Bogota')::date then
    -- El panel guarda solicitudes de ayuda sin productos como incidentes.
    if new.status = 'incident' and new.source = 'agent'
       and new.source_payload ->> 'helpWithoutForm' = 'true' then return new; end if;
    if tg_op = 'INSERT' or old.customer_type <> 'wholesale'
       or (new.status is distinct from old.status and new.status in ('received','confirmed','preparing','ready','dispatched','delivered'))
       or (old.deleted_at is not null and new.deleted_at is null) then
      raise exception using errcode = 'PW001', message = 'Del 1 al 3 de enero no estamos disponibles. Volvemos a recibir y entregar pedidos mayoristas el 4 de enero.';
    end if;
  end if;
  return new;
end
$function$;
