(() => {
    const preferredNames = [
        ["Pokémon", "Pokemon"],
        ["Harry Potter"],
        ["LEGO", "Legos", "LEGO set", "LEGO sets"],
        ["Books", "Book"],
        ["Toys", "Toy"],
        ["Posters", "Poster"],
        ["Switch Games", "Switch game"],
        ["Board Games", "Board game"],
        ["Tech", "Electronics", "Electronics/Tech"],
        ["Stuffed Animals", "Stuffed animal", "Plushies", "Plushie", "Plushies/Stuffed Animals"],
        ["Video Games + Accessories", "Video Game + Accessories"]
    ];
    const inferredLabels = [
        ["Pokémon", /\b(?:pokemon|pikachu|eevee|pokedex|poke ?balls?)\b/, true],
        ["Harry Potter", /\b(?:harry potter|hogwarts|wizarding world|fantastic beasts|gryffindor|hufflepuff|ravenclaw|slytherin)\b/, true],
        ["LEGO", /\blegos?\b/, true],
        ["Books", /\b(?:e?books?|hardcovers?|paperbacks?|novels?|manga)\b/, false,
            /\b(?:book nooks?|book ?ends?|bookmarks?|book stands?|book sleeves?)\b/],
        ["Switch Games", /\b(?:nintendo switch|switch(?: 2)? (?:edition|(?:video )?games?))\b/, false,
            /\b(?:accessor(?:y|ies)|amiibo|consoles?|controllers?|joy cons?|chargers?|docks?|(?:carrying|storage|switch(?: 2)?) cases?|case only|screen protectors?|guides?|manuals?|books?)\b/],
        ["Board Games", /\b(?:board|tabletop) games?\b/]
    ];

    function cleanLabel(value) {
        return typeof value === "string" ? value.trim().replace(/\s+/g, " ").replace(/\s*\/\s*/g, "/") : "";
    }

    function fold(value) {
        return String(value ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    }

    function keyFor(value) {
        return fold(cleanLabel(value));
    }

    const aliasesByKey = new Map(preferredNames.flatMap(names =>
        names.map(alias => [keyFor(alias), names])
    ));

    function uniqueLabels(values) {
        const labels = new Map();
        for (const value of Array.isArray(values) ? values : []) {
            const name = aliasesByKey.get(keyFor(value))?.[0] || cleanLabel(value);
            const key = keyFor(name);
            if (key && !labels.has(key)) labels.set(key, name);
        }
        return [...labels.values()];
    }

    function searchText(value) {
        return fold(value)
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .replace(/\blegos\b/g, "lego")
            .trim();
    }

    function labelSearchText(label) {
        const names = aliasesByKey.get(keyFor(label)) || [label];
        return searchText(names.join(" "));
    }

    function legacyCategories(value) {
        const category = cleanLabel(value);
        if (!category || keyFor(category) === "other") return [];
        if (category.startsWith("[") || category.startsWith('"')) {
            try {
                const parsed = JSON.parse(category.startsWith("[") ? category : "[" + category + "]");
                if (Array.isArray(parsed)) return parsed;
            } catch {
                // Keep category names that include literal brackets or quotation marks.
            }
        }
        return [category];
    }

    function forGift(gift) {
        if (Array.isArray(gift.labels)) return uniqueLabels(gift.labels);

        const categories = legacyCategories(gift.category);
        const tags = uniqueLabels(gift.tags);
        if (tags.length) return uniqueLabels([...categories, ...tags]);

        const titleAndCategories = searchText([gift.title, ...categories].join(" "));
        const summary = searchText([titleAndCategories, gift.description].join(" "));
        const inferred = inferredLabels.filter(([, pattern, useDescription, exclude]) =>
            pattern.test(useDescription ? summary : titleAndCategories) && !exclude?.test(titleAndCategories)
        ).map(([name]) => name);
        return uniqueLabels([...categories, ...inferred]);
    }

    globalThis.supportGiftLabels = Object.freeze({ forGift, keyFor, searchText, labelSearchText, uniqueLabels });
})();
