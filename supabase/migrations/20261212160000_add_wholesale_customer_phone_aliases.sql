-- Un cliente mayorista puede autorizar más de un celular y una misma persona
-- puede hacer pedidos para varios establecimientos. El teléfono de la ficha se
-- conserva como principal; esta tabla mantiene todos los números autorizados.

create table public.wholesale_customer_phone_aliases (
  customer_id bigint not null references public.customers (id) on delete cascade,
  phone text not null,
  normalized_phone text not null check (normalized_phone <> ''),
  created_at timestamptz not null default now(),
  primary key (customer_id, normalized_phone)
);

create index wholesale_customer_phone_aliases_phone_idx
  on public.wholesale_customer_phone_aliases (normalized_phone, customer_id);

alter table public.wholesale_customer_phone_aliases enable row level security;
revoke all on table public.wholesale_customer_phone_aliases from anon, authenticated;

create function public.normalized_wholesale_phone(value text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select case
    when length(regexp_replace(value, '[^0-9]+', '', 'g')) = 10
      and left(regexp_replace(value, '[^0-9]+', '', 'g'), 1) = '3'
      then '57' || regexp_replace(value, '[^0-9]+', '', 'g')
    else regexp_replace(value, '[^0-9]+', '', 'g')
  end
$$;

revoke all on function public.normalized_wholesale_phone(text) from public, anon, authenticated;
grant execute on function public.normalized_wholesale_phone(text) to service_role;

create function public.capture_wholesale_customer_phone_alias()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  old_phone text;
  new_phone text;
begin
  if tg_op = 'UPDATE' and old.customer_type = 'wholesale' then
    old_phone := public.normalized_wholesale_phone(old.phone);
    if old_phone <> '' then
      insert into public.wholesale_customer_phone_aliases (customer_id, phone, normalized_phone)
      values (old.id, old.phone, old_phone)
      on conflict (customer_id, normalized_phone) do nothing;
    end if;
  end if;

  if new.customer_type = 'wholesale' then
    new_phone := public.normalized_wholesale_phone(new.phone);
    if new_phone <> '' then
      insert into public.wholesale_customer_phone_aliases (customer_id, phone, normalized_phone)
      values (new.id, new.phone, new_phone)
      on conflict (customer_id, normalized_phone) do update set phone = excluded.phone;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.capture_wholesale_customer_phone_alias() from public, anon, authenticated;
grant execute on function public.capture_wholesale_customer_phone_alias() to service_role;

create trigger customers_capture_wholesale_phone_alias
after insert or update of phone, customer_type on public.customers
for each row execute function public.capture_wholesale_customer_phone_alias();

insert into public.wholesale_customer_phone_aliases (customer_id, phone, normalized_phone)
select id, phone, public.normalized_wholesale_phone(phone)
from public.customers
where customer_type = 'wholesale'
  and public.normalized_wholesale_phone(phone) <> ''
on conflict (customer_id, normalized_phone) do update set phone = excluded.phone;

-- El Diamante se volvió a inscribir desde otro celular con el mismo documento.
-- Conservamos la ficha histórica y autorizamos en ella todos sus números.
with diamante as (
  select id,
         first_value(id) over (order by created_at, id) as target_id,
         wholesale_registered_at
  from public.customers
  where customer_type = 'wholesale'
    and regexp_replace(coalesce(tax_id, ''), '[^0-9]+', '', 'g') = '1091162219'
), aliases as (
  insert into public.wholesale_customer_phone_aliases (customer_id, phone, normalized_phone)
  select distinct d.target_id, a.phone, a.normalized_phone
  from diamante d
  join public.wholesale_customer_phone_aliases a on a.customer_id = d.id
  on conflict (customer_id, normalized_phone) do update set phone = excluded.phone
  returning customer_id
)
update public.customers target
set wholesale_registered_at = source.registered_at
from (
  select target_id, max(wholesale_registered_at) as registered_at
  from diamante
  group by target_id
) source
where target.id = source.target_id;

with diamante as (
  select id, first_value(id) over (order by created_at, id) as target_id
  from public.customers
  where customer_type = 'wholesale'
    and regexp_replace(coalesce(tax_id, ''), '[^0-9]+', '', 'g') = '1091162219'
)
update public.orders o set customer_id = d.target_id
from diamante d where o.customer_id = d.id and d.id <> d.target_id;

with diamante as (
  select id, first_value(id) over (order by created_at, id) as target_id
  from public.customers
  where customer_type = 'wholesale'
    and regexp_replace(coalesce(tax_id, ''), '[^0-9]+', '', 'g') = '1091162219'
)
update public.form_submissions f set customer_id = d.target_id
from diamante d where f.customer_id = d.id and d.id <> d.target_id;

with diamante as (
  select id, first_value(id) over (order by created_at, id) as target_id
  from public.customers
  where customer_type = 'wholesale'
    and regexp_replace(coalesce(tax_id, ''), '[^0-9]+', '', 'g') = '1091162219'
)
update public.customers c set is_active = false
from diamante d where c.id = d.id and d.id <> d.target_id;

-- El celular compartido debe mostrar los dos negocios con historial real. La
-- inscripción duplicada de Si Pasas por San Gil se consolida en su ficha activa.
with si_pasas as (
  select c.id,
         first_value(c.id) over (
           order by (select count(*) from public.orders o where o.customer_id = c.id) desc, c.created_at, c.id
         ) as target_id,
         c.wholesale_registered_at
  from public.customers c
  where c.customer_type = 'wholesale'
    and regexp_replace(lower(coalesce(c.business_name, '')), '[^a-z0-9]+', '', 'g') like '%sipasasporsangil%'
), aliases as (
  insert into public.wholesale_customer_phone_aliases (customer_id, phone, normalized_phone)
  select distinct s.target_id, a.phone, a.normalized_phone
  from si_pasas s
  join public.wholesale_customer_phone_aliases a on a.customer_id = s.id
  on conflict (customer_id, normalized_phone) do update set phone = excluded.phone
  returning customer_id
)
update public.customers target
set wholesale_registered_at = source.registered_at,
    registration_source = coalesce(target.registration_source, 'authorized_shared_phone')
from (
  select target_id, max(wholesale_registered_at) as registered_at
  from si_pasas
  group by target_id
) source
where target.id = source.target_id;

with si_pasas as (
  select c.id,
         first_value(c.id) over (
           order by (select count(*) from public.orders o where o.customer_id = c.id) desc, c.created_at, c.id
         ) as target_id
  from public.customers c
  where c.customer_type = 'wholesale'
    and regexp_replace(lower(coalesce(c.business_name, '')), '[^a-z0-9]+', '', 'g') like '%sipasasporsangil%'
)
update public.orders o set customer_id = s.target_id
from si_pasas s where o.customer_id = s.id and s.id <> s.target_id;

with si_pasas as (
  select c.id,
         first_value(c.id) over (
           order by (select count(*) from public.orders o where o.customer_id = c.id) desc, c.created_at, c.id
         ) as target_id
  from public.customers c
  where c.customer_type = 'wholesale'
    and regexp_replace(lower(coalesce(c.business_name, '')), '[^a-z0-9]+', '', 'g') like '%sipasasporsangil%'
)
update public.form_submissions f set customer_id = s.target_id
from si_pasas s where f.customer_id = s.id and s.id <> s.target_id;

with si_pasas as (
  select c.id,
         first_value(c.id) over (
           order by (select count(*) from public.orders o where o.customer_id = c.id) desc, c.created_at, c.id
         ) as target_id
  from public.customers c
  where c.customer_type = 'wholesale'
    and regexp_replace(lower(coalesce(c.business_name, '')), '[^a-z0-9]+', '', 'g') like '%sipasasporsangil%'
)
update public.customers c set is_active = false
from si_pasas s where c.id = s.id and s.id <> s.target_id;

update public.customers
set wholesale_registered_at = coalesce(wholesale_registered_at, now()),
    registration_source = coalesce(registration_source, 'authorized_shared_phone')
where customer_type = 'wholesale'
  and is_active = true
  and lower(coalesce(business_name, '')) = 'la terraza del sabor'
  and public.normalized_wholesale_phone(phone) = '573104553861';

comment on table public.wholesale_customer_phone_aliases is
  'Celulares autorizados para identificar cada establecimiento en el portal mayorista.';
