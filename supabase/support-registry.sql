-- Aaron Schlossberg's Universe: cross-store support registry
-- Run this file in the Supabase SQL Editor to install or update the registry.
--
-- Security model:
--   * The browser never connects to these tables directly.
--   * Row Level Security is enabled with no public policies.
--   * Only the public Edge Function, using a server-side secret key, may call
--     the four narrowly-scoped RPC functions below.
--   * Reservations contain a random claim token and a one-way rate-limit
--     fingerprint. No visitor name, email address, or raw IP address is stored.

create schema if not exists private;

revoke all on schema private from public;
revoke all on schema private from anon;
revoke all on schema private from authenticated;
grant usage on schema private to service_role;

create table if not exists public.support_items (
    id uuid primary key default gen_random_uuid(),
    title text not null check (char_length(title) between 1 and 180),
    description text not null default '' check (char_length(description) <= 1000),
    category text not null default 'Other' check (char_length(category) between 1 and 80),
    image_url text check (
        image_url is null
        or image_url ~ '^https://'
        or image_url ~ '^/'
    ),
    priority smallint not null default 3 check (priority between 1 and 3),
    quantity_wanted integer not null default 1 check (quantity_wanted between 1 and 99),
    active boolean not null default true,
    sort_order integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Public Throne item pages for gifts with checkout on Throne.
alter table public.support_items
    add column if not exists throne_url text unique check (
        throne_url ~ '^https://throne[.]com/[A-Za-z0-9_.-]+/item/[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}/?$'
    );

alter table public.support_items
    add column if not exists tags text[] not null default '{}'::text[];

comment on column public.support_items.tags is
    'Public gift filter labels. An empty list uses automatic matching.';

alter table public.support_items
    add column if not exists source_stores text[] not null default '{}'::text[];

comment on column public.support_items.source_stores is
    'Public names of the original retailers for a gift sent through Throne.';

alter table public.support_items
    add column if not exists labels text[];

comment on column public.support_items.labels is
    'Public gift labels. NULL uses the existing category and tags. An empty array clears the labels.';

create table if not exists public.support_item_links (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references public.support_items(id) on delete cascade,
    retailer text not null check (char_length(retailer) between 1 and 80),
    url text not null check (url ~ '^https://'),
    price_cents bigint check (price_cents is null or price_cents >= 0),
    currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
    is_primary boolean not null default false,
    active boolean not null default true,
    sort_order integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (item_id, url)
);

create table if not exists public.support_claims (
    id uuid primary key default gen_random_uuid(),
    item_id uuid not null references public.support_items(id) on delete restrict,
    claim_token uuid not null default gen_random_uuid() unique,
    status text not null default 'reserved' check (status in ('reserved', 'purchased', 'released')),
    fingerprint_hash text check (fingerprint_hash is null or char_length(fingerprint_hash) = 64),
    expires_at timestamptz not null default (now() + interval '48 hours'),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.support_claim_events (
    id bigint generated always as identity primary key,
    fingerprint_hash text not null check (char_length(fingerprint_hash) = 64),
    created_at timestamptz not null default now()
);

create index if not exists support_items_public_order_idx
    on public.support_items (active, priority, sort_order, created_at);

create index if not exists support_item_links_item_idx
    on public.support_item_links (item_id, active, is_primary, sort_order);

create index if not exists support_claims_item_status_idx
    on public.support_claims (item_id, status, expires_at);

create index if not exists support_claims_fingerprint_idx
    on public.support_claims (fingerprint_hash, status, expires_at)
    where fingerprint_hash is not null;

create index if not exists support_claim_events_rate_idx
    on public.support_claim_events (fingerprint_hash, created_at);

create or replace function private.support_set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

revoke all on function private.support_set_updated_at() from public;
revoke all on function private.support_set_updated_at() from anon;
revoke all on function private.support_set_updated_at() from authenticated;

drop trigger if exists support_items_set_updated_at on public.support_items;
create trigger support_items_set_updated_at
before update on public.support_items
for each row execute function private.support_set_updated_at();

drop trigger if exists support_item_links_set_updated_at on public.support_item_links;
create trigger support_item_links_set_updated_at
before update on public.support_item_links
for each row execute function private.support_set_updated_at();

drop trigger if exists support_claims_set_updated_at on public.support_claims;
create trigger support_claims_set_updated_at
before update on public.support_claims
for each row execute function private.support_set_updated_at();

alter table public.support_items enable row level security;
alter table public.support_item_links enable row level security;
alter table public.support_claims enable row level security;
alter table public.support_claim_events enable row level security;

revoke all on table public.support_items from public, anon, authenticated;
revoke all on table public.support_item_links from public, anon, authenticated;
revoke all on table public.support_claims from public, anon, authenticated;
revoke all on table public.support_claim_events from public, anon, authenticated;

grant select, update on table public.support_items to service_role;
grant select on table public.support_item_links to service_role;
grant select, insert, update on table public.support_claims to service_role;
grant select, insert, delete on table public.support_claim_events to service_role;
grant usage, select on sequence public.support_claim_events_id_seq to service_role;

create or replace function public.support_get_items_internal()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    result jsonb;
begin
    update public.support_claims
    set status = 'released', fingerprint_hash = null
    where status = 'reserved' and expires_at <= now();

    select coalesce(jsonb_agg(to_jsonb(available_item) order by available_item.priority, available_item.sort_order, available_item.title), '[]'::jsonb)
    into result
    from (
        select
            item.id,
            item.title,
            item.description,
            item.category,
            item.tags,
            item.labels,
            item.image_url,
            item.priority,
            item.sort_order,
            item.throne_url,
            item.source_stores,
            item.quantity_wanted - coalesce(claimed.claim_count, 0) as available_quantity,
            (
                select coalesce(
                    jsonb_agg(
                        jsonb_build_object(
                            'retailer', link.retailer,
                            'url', link.url,
                            'price_cents', link.price_cents,
                            'currency', link.currency
                        )
                        order by link.is_primary desc, link.sort_order, link.retailer
                    ),
                    '[]'::jsonb
                )
                from public.support_item_links as link
                where link.item_id = item.id and link.active and item.throne_url is null
            ) as links
        from public.support_items as item
        left join (
            select claim.item_id, count(*)::integer as claim_count
            from public.support_claims as claim
            where claim.status = 'purchased'
               or (claim.status = 'reserved' and claim.expires_at > now())
            group by claim.item_id
        ) as claimed on claimed.item_id = item.id
        where item.active
          and item.quantity_wanted > coalesce(claimed.claim_count, 0)
          and (
              item.throne_url is not null
              or exists (
                  select 1
                  from public.support_item_links as active_link
                  where active_link.item_id = item.id and active_link.active
              )
          )
    ) as available_item;

    return result;
end;
$$;

create or replace function public.support_reserve_item_internal(
    p_item_id uuid,
    p_fingerprint text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    selected_item public.support_items%rowtype;
    active_claims integer;
    recent_claims integer;
    new_claim public.support_claims%rowtype;
    item_links jsonb;
begin
    if p_fingerprint is null or char_length(p_fingerprint) <> 64 then
        raise exception using errcode = 'P0001', message = 'INVALID_FINGERPRINT';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_item_id::text, 0));

    update public.support_claims
    set status = 'released', fingerprint_hash = null
    where status = 'reserved' and expires_at <= now();

    select item.*
    into selected_item
    from public.support_items as item
    where item.id = p_item_id and item.active and item.throne_url is null
    for update;

    if not found then
        raise exception using errcode = 'P0001', message = 'ITEM_NOT_FOUND';
    end if;

    if not exists (
        select 1
        from public.support_item_links as link
        where link.item_id = p_item_id and link.active
    ) then
        raise exception using errcode = 'P0001', message = 'ITEM_NOT_FOUND';
    end if;

    select count(*)::integer
    into active_claims
    from public.support_claims as claim
    where claim.item_id = p_item_id
      and (
          claim.status = 'purchased'
          or (claim.status = 'reserved' and claim.expires_at > now())
      );

    if active_claims >= selected_item.quantity_wanted then
        raise exception using errcode = 'P0001', message = 'ITEM_UNAVAILABLE';
    end if;

    delete from public.support_claim_events
    where created_at < now() - interval '24 hours';

    select count(*)::integer
    into recent_claims
    from public.support_claim_events as event
    where event.fingerprint_hash = p_fingerprint
      and event.created_at > now() - interval '1 hour';

    if recent_claims >= 10 then
        raise exception using errcode = 'P0001', message = 'RATE_LIMITED';
    end if;

    select count(*)::integer
    into active_claims
    from public.support_claims as claim
    where claim.fingerprint_hash = p_fingerprint
      and claim.status = 'reserved'
      and claim.expires_at > now();

    if active_claims >= 5 then
        raise exception using errcode = 'P0001', message = 'TOO_MANY_ACTIVE';
    end if;

    insert into public.support_claim_events (fingerprint_hash)
    values (p_fingerprint);

    insert into public.support_claims (item_id, fingerprint_hash)
    values (p_item_id, p_fingerprint)
    returning * into new_claim;

    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'retailer', link.retailer,
                'url', link.url,
                'price_cents', link.price_cents,
                'currency', link.currency
            )
            order by link.is_primary desc, link.sort_order, link.retailer
        ),
        '[]'::jsonb
    )
    into item_links
    from public.support_item_links as link
    where link.item_id = p_item_id and link.active;

    return jsonb_build_object(
        'token', new_claim.claim_token,
        'status', new_claim.status,
        'expires_at', new_claim.expires_at,
        'title', selected_item.title,
        'links', item_links
    );
end;
$$;

create or replace function public.support_get_claims_internal(p_tokens uuid[])
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    result jsonb;
begin
    if coalesce(array_length(p_tokens, 1), 0) > 20 then
        raise exception using errcode = 'P0001', message = 'TOO_MANY_TOKENS';
    end if;

    update public.support_claims
    set status = 'released', fingerprint_hash = null
    where status = 'reserved' and expires_at <= now();

    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'token', claim.claim_token,
                'status', claim.status,
                'expires_at', claim.expires_at,
                'title', item.title,
                'links', coalesce(links.value, '[]'::jsonb)
            )
            order by claim.created_at desc
        ),
        '[]'::jsonb
    )
    into result
    from public.support_claims as claim
    join public.support_items as item on item.id = claim.item_id
    left join lateral (
        select jsonb_agg(
            jsonb_build_object(
                'retailer', link.retailer,
                'url', link.url,
                'price_cents', link.price_cents,
                'currency', link.currency
            )
            order by link.is_primary desc, link.sort_order, link.retailer
        ) as value
        from public.support_item_links as link
        where link.item_id = claim.item_id and link.active
    ) as links on true
    where claim.claim_token = any(p_tokens);

    return result;
end;
$$;

create or replace function public.support_update_claim_internal(
    p_token uuid,
    p_status text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    selected_claim public.support_claims%rowtype;
begin
    if p_status not in ('purchased', 'released') then
        raise exception using errcode = 'P0001', message = 'INVALID_ACTION';
    end if;

    select claim.*
    into selected_claim
    from public.support_claims as claim
    where claim.claim_token = p_token
    for update;

    if not found then
        raise exception using errcode = 'P0001', message = 'CLAIM_NOT_FOUND';
    end if;

    if selected_claim.status = p_status then
        return jsonb_build_object('status', selected_claim.status);
    end if;

    if selected_claim.status <> 'reserved' then
        raise exception using errcode = 'P0001', message = 'CLAIM_NOT_FOUND';
    end if;

    if selected_claim.expires_at <= now() then
        update public.support_claims
        set status = 'released', fingerprint_hash = null
        where id = selected_claim.id;

        return jsonb_build_object('status', 'released', 'expired', true);
    end if;

    update public.support_claims
    set status = p_status, fingerprint_hash = null
    where id = selected_claim.id;

    return jsonb_build_object('status', p_status);
end;
$$;

revoke all on function public.support_get_items_internal() from public, anon, authenticated;
revoke all on function public.support_reserve_item_internal(uuid, text) from public, anon, authenticated;
revoke all on function public.support_get_claims_internal(uuid[]) from public, anon, authenticated;
revoke all on function public.support_update_claim_internal(uuid, text) from public, anon, authenticated;

grant execute on function public.support_get_items_internal() to service_role;
grant execute on function public.support_reserve_item_internal(uuid, text) to service_role;
grant execute on function public.support_get_claims_internal(uuid[]) to service_role;
grant execute on function public.support_update_claim_internal(uuid, text) to service_role;

comment on table public.support_items is 'Admin-managed gifts displayed on the public support page.';
comment on table public.support_item_links is 'One or more retailer purchase links for each support item.';
comment on table public.support_claims is 'Anonymous, token-based reservations and completed gift claims.';
comment on table public.support_claim_events is 'Short-lived one-way fingerprints used only for reservation rate limiting.';

-- Example item (edit the values, then run it separately):
--
-- with new_item as (
--     insert into public.support_items
--         (title, description, category, image_url, priority, quantity_wanted)
--     values
--         ('Example Gift', 'Why this would be useful or fun.', 'Creative Tools',
--          'https://example.com/image.jpg', 2, 1)
--     returning id
-- )
-- insert into public.support_item_links
--     (item_id, retailer, url, price_cents, currency, is_primary, sort_order)
-- select id, 'Example Store', 'https://example.com/product', 2499, 'USD', true, 0
-- from new_item;
