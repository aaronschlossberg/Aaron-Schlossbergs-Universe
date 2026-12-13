-- Run once in the Supabase SQL Editor after the existing gift registry updates.
-- Existing gifts keep their IDs and labels from earlier fields until edited.
-- Enter labels such as ["Toys", "Harry Potter"] in the Table Editor.

begin;

alter table public.support_items
    add column if not exists labels text[];

comment on column public.support_items.labels is
    'Public gift labels. NULL uses the existing category and tags. An empty array clears the labels.';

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

revoke all on function public.support_get_items_internal() from public, anon, authenticated;
grant execute on function public.support_get_items_internal() to service_role;

commit;
