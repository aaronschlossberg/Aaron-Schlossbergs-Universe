-- ASU Site Desk | Gift management. Run once after signing into /admin/.
-- In the SQL Editor only, replace YOUR_GOOGLE_EMAIL with the Site Desk admin email.
begin;
create schema if not exists asu_gift_admin;
revoke all on schema asu_gift_admin from public, anon, authenticated;

create table if not exists asu_gift_admin.support_desk_owner (
    singleton boolean primary key default true check (singleton),
    user_id uuid not null references auth.users(id) on delete cascade,
    email text not null
);
alter table asu_gift_admin.support_desk_owner enable row level security;
revoke all on asu_gift_admin.support_desk_owner from public, anon, authenticated;

do $setup$
declare
    owner_email text := lower(trim('YOUR_GOOGLE_EMAIL'));
    owner_id uuid;
begin
    select u.id into strict owner_id
    from auth.users u
    join auth.identities i on i.user_id = u.id and i.provider = 'google'
    where lower(u.email) = owner_email and u.email_confirmed_at is not null
      and lower(i.identity_data->>'email') = owner_email
      and i.identity_data->>'email_verified' = 'true';

    insert into asu_gift_admin.support_desk_owner (user_id, email) values (owner_id, owner_email)
    on conflict (singleton) do update set user_id = excluded.user_id, email = excluded.email;
exception when no_data_found or too_many_rows then
    raise exception 'Expected one verified Google user. Sign into Site Desk first and check the email and Supabase project.';
end;
$setup$;

alter table public.support_items
    add column if not exists labels text[],
    add column if not exists source_stores text[] not null default '{}',
    add column if not exists deleted_at timestamptz;
alter table public.support_items drop constraint if exists support_trash_hidden;
alter table public.support_items add constraint support_trash_hidden check (deleted_at is null or not active);

-- Keep the privileged function in the non-exposed schema. The public wrapper
-- runs as the caller. Neither anonymous nor signed-in users get table grants.
create or replace function asu_gift_admin.support_desk_gifts(payload jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $fn$
declare
    op text := payload->>'op';
    gift public.support_items%rowtype;
    original public.support_items%rowtype;
    selected uuid;
    entries jsonb;
begin
    if not exists (
        select 1 from asu_gift_admin.support_desk_owner owner
        join auth.users u on u.id = owner.user_id
        join auth.identities i on i.user_id = u.id and i.provider = 'google'
        where owner.user_id = (select auth.uid())
          and lower(u.email) = owner.email and u.email_confirmed_at is not null
          and lower(i.identity_data->>'email') = owner.email
          and i.identity_data->>'email_verified' = 'true'
    ) then
        raise exception 'Site Desk only' using errcode = '42501';
    end if;
    if op is null or op not in ('list','add','edit','deactivate','restore','trash','purge') then
        raise exception 'Invalid operation';
    end if;
    if op not in ('list','add') then
        selected := (payload->>'id')::uuid;
        select * into original from public.support_items where id = selected for update;
        if not found or original.updated_at is distinct from (payload->>'revision')::timestamptz then
            raise exception 'STALE_GIFT';
        end if;
        if (original.deleted_at is not null and op not in ('restore','purge'))
            or (original.deleted_at is null and op = 'purge')
            or (op = 'restore' and original.active)
            or (op = 'deactivate' and not original.active) then
            raise exception 'STALE_GIFT';
        end if;
    end if;

    if op in ('add','edit') then
        select * into gift from jsonb_populate_record(null::public.support_items, payload->'row');
        if gift.throne_url is null and (op = 'add' or original.throne_url is not null) then
            raise exception 'Missing gift URL';
        end if;
        if gift.throne_url is not null then
            -- Match the gift ID even if an older URL ends in a slash.
            perform pg_advisory_xact_lock(hashtext(lower(right(rtrim(gift.throne_url, '/'),36))));
            if exists (select 1 from public.support_items s where s.id is distinct from selected
                and lower(right(rtrim(s.throne_url, '/'),36)) = lower(right(rtrim(gift.throne_url, '/'),36))) then
                raise exception 'DUPLICATE_GIFT';
            end if;
        end if;
        if op = 'add' then
            insert into public.support_items (title, description, throne_url, image_url, priority,
                sort_order, quantity_wanted, labels, source_stores, active)
            values (gift.title, gift.description, gift.throne_url, gift.image_url, gift.priority,
                gift.sort_order, gift.quantity_wanted, gift.labels, gift.source_stores, gift.active)
            returning id into selected;
        else
            update public.support_items set title = gift.title, description = gift.description,
                throne_url = gift.throne_url, image_url = gift.image_url, priority = gift.priority,
                sort_order = gift.sort_order, quantity_wanted = gift.quantity_wanted,
                labels = gift.labels, source_stores = gift.source_stores, active = gift.active
            where id = selected;
        end if;
    elsif op = 'purge' then
        -- The registry's restrictive foreign key protects all claim history.
        delete from public.support_items where id = selected;
        selected := null;
    elsif op in ('restore','deactivate','trash') then
        update public.support_items set active = (op = 'restore'),
            deleted_at = case when op = 'trash' then now() end where id = selected;
    end if;

    select coalesce(jsonb_agg(to_jsonb(s) order by s.priority, s.sort_order, s.title, s.id), '[]')
    into entries from (
        select id, title, description, category, tags, labels, source_stores, image_url, throne_url,
            priority, sort_order, quantity_wanted, active, deleted_at, updated_at
        from public.support_items
    ) s;
    return jsonb_build_object('rows', entries, 'selected', selected);
end;
$fn$;

create or replace function public.site_desk_gifts(payload jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select asu_gift_admin.support_desk_gifts(payload) $$;

revoke all on function asu_gift_admin.support_desk_gifts(jsonb) from public, anon, authenticated;
revoke all on function public.site_desk_gifts(jsonb) from public, anon, authenticated;
grant usage on schema asu_gift_admin to authenticated;
grant execute on function asu_gift_admin.support_desk_gifts(jsonb) to authenticated;
grant execute on function public.site_desk_gifts(jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
