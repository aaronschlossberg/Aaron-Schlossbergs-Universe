-- Run after the updated support-registry.sql and the Support page deployment.
-- Link the existing shirt card and add the Colosseum case.

begin;

update public.support_items as item
set throne_url = 'https://throne.com/aaronschlossberg/item/a58572d5-6baa-428d-a88f-27fba6a4dcdd',
    image_url = coalesce(item.image_url, 'https://i.ebayimg.com/images/g/mE8AAOSwhZFf24mZ/s-l1600.jpg'),
    active = true
where item.title = 'Pokémon Champion Red Sun and Moon “96” T-shirt (Size M)'
  and item.throne_url is null
  and not exists (
      select 1
      from public.support_items as linked_item
      where linked_item.throne_url = 'https://throne.com/aaronschlossberg/item/a58572d5-6baa-428d-a88f-27fba6a4dcdd'
  );

insert into public.support_items
    (title, description, category, image_url, priority, sort_order, throne_url)
values
    (
        'Pokémon Colosseum Case (CASE ONLY)',
        'I already own the Pokémon Colosseum disc and would love a GameCube case for it.',
        'Video Game Accessories',
        'https://i.ebayimg.com/images/g/tx0AAeSwzOprFz6F/s-l1600.jpg',
        2,
        10,
        'https://throne.com/aaronschlossberg/item/b6e89635-7e0f-41f3-a262-68350371d1ec'
    ),
    (
        'Pokémon Champion Red Sun and Moon “96” T-shirt (Size M)',
        'T-shirt from the strongest Pokémon trainer ever.',
        'T-shirt/Clothing/Costume',
        'https://i.ebayimg.com/images/g/mE8AAOSwhZFf24mZ/s-l1600.jpg',
        2,
        0,
        'https://throne.com/aaronschlossberg/item/a58572d5-6baa-428d-a88f-27fba6a4dcdd'
    )
on conflict (throne_url) do nothing;

commit;
