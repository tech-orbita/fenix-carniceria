-- Lista Mayorista Tienda del 28/12/2026. Mantener el historial y los demás precios.
do $$
declare
  effective_at timestamptz := now();
  changed integer;
begin
  with previous as (
    update public.product_prices pp
    set valid_until = effective_at
    from public.products p, (values
      ('cerdo:pulpa de cerdo criollo', 8750),
      ('cerdo:chuleta de cerdo criollo', 6500),
      ('pollo:filete de pechuga', 9500)
    ) as prices(catalog_key, libra)
    where pp.product_id = p.id and p.catalog_key = prices.catalog_key
      and pp.segment = 'mayorista' and pp.valid_until is null
      and pp.unit in ('libra', 'kilo')
    returning pp.product_id, pp.segment, pp.unit, pp.currency, pp.source_product_name,
      prices.libra * case when pp.unit = 'kilo' then 2 else 1 end as amount
  )
  insert into public.product_prices (
    product_id, segment, unit, amount, currency, source_file, source_product_name, source_date, valid_from
  )
  select product_id, segment, unit, amount, currency, 'mayorista-2026-12-28.png',
         source_product_name, date '2026-12-28', effective_at
  from previous;
  get diagnostics changed = row_count;
  if changed <> 6 then
    raise exception 'Se esperaban seis precios mayoristas, se encontraron %', changed;
  end if;
end
$$;

-- Aplica también a integraciones antiguas y solicitudes que cruzan la medianoche.
create function public.check_wholesale_year_end_2026()
returns trigger language plpgsql security invoker set search_path = ''
as $$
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
      raise exception using errcode = 'PW001', message = 'Estamos de vacaciones. Volvemos a recibir y entregar pedidos mayoristas el 4 de enero.';
    end if;
  end if;
  return new;
end
$$;

revoke execute on function public.check_wholesale_year_end_2026() from public, anon, authenticated;
create trigger orders_wholesale_year_end_2026
before insert or update of requested_delivery_at, customer_type, status, deleted_at on public.orders
for each row when (new.customer_type = 'wholesale')
execute function public.check_wholesale_year_end_2026();
