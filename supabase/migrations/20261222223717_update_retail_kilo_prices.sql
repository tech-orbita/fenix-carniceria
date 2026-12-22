-- Precios minoristas confirmados el 22 de diciembre de 2026. La operación
-- vende estos productos por kilo; se conserva también el valor fuente por
-- libra para que ambas unidades permanezcan consistentes en el historial.
do $$
declare
  effective_at timestamptz := now();
  inserted_count integer;
begin
  update public.product_prices pp
  set valid_until = effective_at
  from public.products p
  where pp.product_id = p.id
    and pp.segment = 'minorista'
    and pp.unit in ('libra', 'kilo')
    and pp.valid_until is null
    and p.catalog_key in ('cerdo:chuleta', 'cerdo:pulpa');

  insert into public.product_prices (
    product_id,
    segment,
    unit,
    amount,
    currency,
    source_file,
    source_product_name,
    source_date,
    valid_from,
    valid_until
  )
  select
    p.id,
    prices.segment,
    prices.unit,
    prices.amount,
    'COP',
    'Solicitud directa de Fenix J.A. 2026-12-22',
    prices.source_product_name,
    date '2026-12-22',
    effective_at,
    null
  from (values
    ('cerdo:chuleta', 'minorista', 'libra', 7000::numeric, 'Chuleta'),
    ('cerdo:chuleta', 'minorista', 'kilo', 14000::numeric, 'Chuleta'),
    ('cerdo:pulpa', 'minorista', 'libra', 11000::numeric, 'Pulpa de cerdo'),
    ('cerdo:pulpa', 'minorista', 'kilo', 22000::numeric, 'Pulpa de cerdo')
  ) as prices(catalog_key, segment, unit, amount, source_product_name)
  join public.products p on p.catalog_key = prices.catalog_key;

  get diagnostics inserted_count = row_count;
  if inserted_count <> 4 then
    raise exception 'Se esperaban 4 precios minoristas nuevos y se insertaron %', inserted_count;
  end if;
end
$$;
