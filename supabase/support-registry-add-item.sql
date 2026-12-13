-- Add one item to the cross-store gift list.
-- The registry must already have the tags column.
--
-- 1. Open Supabase Dashboard -> SQL Editor -> New query.
-- 2. Paste this file into the query.
-- 3. Replace the example item and retailer values below.
-- 4. Change ready_to_add from false to true.
-- 5. Run the query. The item will appear on /support/ immediately.
--
-- Notes:
--   * priority: 1 = high, 2 = medium, 3 = low
--   * gift_tags: use array['Pokémon', 'Switch Games'] for manual filters or
--     array[]::text[] to let the site choose filters automatically
--   * price_cents: 2499 means $24.99; use null when the price varies
--   * image_url: use an https:// URL, a local path such as
--     /assets/img/support/items/example.webp, or null for no image
--   * keep exactly one retailer link marked is_primary = true
--   * uncomment and edit the optional second insert to add another store

do $$
declare
    ready_to_add constant boolean := false;
    gift_tags constant text[] := array[]::text[];
    new_item_id uuid;
begin
    if not ready_to_add then
        raise exception 'Edit the item, set ready_to_add to true, and run again.';
    end if;

    insert into public.support_items
        (title, description, category, tags, image_url, priority, quantity_wanted, active, sort_order)
    values
        (
            'Example Gift',
            'Why this would be useful, fun, or creatively inspiring.',
            'Creative Tools',
            gift_tags,
            null,
            2,
            1,
            true,
            0
        )
    returning id into new_item_id;

    insert into public.support_item_links
        (item_id, retailer, url, price_cents, currency, is_primary, active, sort_order)
    values
        (
            new_item_id,
            'Primary Store',
            'https://example.com/product',
            2499,
            'USD',
            true,
            true,
            0
        );

    -- Optional second store:
    -- insert into public.support_item_links
    --     (item_id, retailer, url, price_cents, currency, is_primary, active, sort_order)
    -- values
    --     (
    --         new_item_id,
    --         'Second Store',
    --         'https://example.com/another-product',
    --         null,
    --         'USD',
    --         false,
    --         true,
    --         1
    --     );
end;
$$;

-- Confirm the newest items and their retailer links.
select
    item.title,
    item.category,
    item.tags,
    item.active,
    link.retailer,
    link.url,
    link.price_cents,
    link.currency,
    link.is_primary
from public.support_items as item
join public.support_item_links as link on link.item_id = item.id
order by item.created_at desc, link.sort_order asc
limit 20;
