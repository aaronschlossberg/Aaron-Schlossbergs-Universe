-- Add manual gift filters to an existing support registry.
-- Run this file once in the Supabase SQL Editor.
-- In Table Editor → support_items, enter tags such as ["Pokémon", "Switch Games"].
-- Use [] for automatic matching. For a new registry, use support-registry.sql.

begin;

alter table public.support_items
    add column if not exists tags text[] not null default '{}'::text[];

comment on column public.support_items.tags is
    'Public gift filter labels. An empty list uses automatic matching.';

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
            item.image_url,
            item.priority,
            item.sort_order,
            item.throne_url,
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

revoke all on function public.support_get_items_internal() from public, anon, authenticated;
grant execute on function public.support_get_items_internal() to service_role;

commit;

-- Optional SQL example for an existing gift:
-- update public.support_items
-- set tags = array['Pokémon', 'Switch Games']
-- where id = 'REPLACE-WITH-GIFT-UUID'::uuid
-- returning title, tags;
