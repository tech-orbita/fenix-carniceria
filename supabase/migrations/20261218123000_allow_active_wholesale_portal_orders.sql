-- Los clientes mayoristas históricos ya están autorizados en el portal por su
-- ficha activa y alias telefónico. La creación final debe aplicar la misma
-- regla y aceptar las unidades descriptivas que reconoce el parser.
create or replace function public.create_wholesale_form_order(
  p_submission_id uuid,
  p_customer_id bigint,
  p_source_reference text,
  p_source_payload jsonb,
  p_status text,
  p_notes text,
  p_items jsonb
)
returns table (order_id bigint, order_number text, order_status text)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_customer public.customers%rowtype;
  v_order public.orders%rowtype;
  v_item jsonb;
  v_position integer := 0;
begin
  select * into v_customer
  from public.customers
  where id = p_customer_id
    and customer_type = 'wholesale'
    and is_active = true;

  if not found then
    raise exception 'Active wholesale customer not found';
  end if;
  if p_status not in ('received', 'needs_review') then
    raise exception 'Invalid order status';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 50 then
    raise exception 'Order items must contain between 1 and 50 rows';
  end if;

  insert into public.orders (
    customer_type,
    customer_id,
    route_id,
    source,
    source_reference,
    source_payload,
    status,
    fulfillment_type,
    requested_delivery_at,
    delivery_address,
    payment_status,
    notes
  ) values (
    'wholesale',
    v_customer.id,
    v_customer.route_id,
    'form',
    p_source_reference,
    coalesce(p_source_payload, '{}'::jsonb),
    p_status,
    'delivery',
    null,
    v_customer.address,
    'pending',
    nullif(trim(p_notes), '')
  ) returning * into v_order;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if coalesce(trim(v_item->>'product_name'), '') = ''
      or coalesce((v_item->>'quantity')::numeric, -1) < 0
      or coalesce(trim(v_item->>'unit'), '') = ''
      or length(trim(v_item->>'unit')) > 30 then
      raise exception 'Invalid order item at row %', v_position + 1;
    end if;
    insert into public.order_items (
      order_id, product_name, quantity, unit, preparation, notes, unit_price, sort_order
    ) values (
      v_order.id,
      left(trim(v_item->>'product_name'), 160),
      (v_item->>'quantity')::numeric,
      left(trim(v_item->>'unit'), 30),
      nullif(left(trim(v_item->>'preparation'), 250), ''),
      nullif(left(trim(v_item->>'notes'), 500), ''),
      0,
      v_position
    );
    v_position := v_position + 1;
  end loop;

  update public.form_submissions
  set customer_id = v_customer.id,
      order_id = v_order.id,
      status = 'created',
      integration_status = 'pending',
      completed_at = now(),
      error_message = null
  where id = p_submission_id;

  insert into public.integration_outbox (event_type, aggregate_type, aggregate_id, payload)
  values (
    'wholesale.order.created',
    'order',
    v_order.id::text,
    jsonb_build_object('order_id', v_order.id, 'submission_id', p_submission_id)
  );

  return query select v_order.id, v_order.order_number, v_order.status;
end;
$$;

revoke all on function public.create_wholesale_form_order(uuid, bigint, text, jsonb, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_wholesale_form_order(uuid, bigint, text, jsonb, text, text, jsonb)
  to service_role;
