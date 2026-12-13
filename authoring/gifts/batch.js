(() => {
    const { forGift, keyFor, uniqueLabels } = globalThis.supportGiftLabels;
    const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    const itemPath = /^\/([a-z0-9_.-]+)\/item\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i;
    const exportQuery = [
        "select id, title, description, category, to_json(tags) as tags,",
        "       to_json(labels) as labels, to_json(source_stores) as source_stores,",
        "       image_url, throne_url, priority, sort_order, quantity_wanted, active,",
        "       updated_at::text as updated_at",
        "from public.support_items",
        "order by priority, sort_order, title;"
    ].join("\n");

    function parseTable(input) {
        const text = input.replace(/^\uFEFF/, "");
        const delimiter = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
        const rows = [];
        let row = [];
        let value = "";
        let quoted = false;

        function endRow() {
            row.push(value);
            if (row.some(cell => cell.trim())) rows.push(row);
            row = [];
            value = "";
        }

        for (let index = 0; index < text.length; index += 1) {
            const character = text[index];
            if (quoted) {
                if (character === '"' && text[index + 1] === '"') {
                    value += '"';
                    index += 1;
                } else if (character === '"') {
                    quoted = false;
                } else {
                    value += character;
                }
            } else if (character === '"' && !value) {
                quoted = true;
            } else if (character === delimiter) {
                row.push(value);
                value = "";
            } else if (character === "\n" || character === "\r") {
                endRow();
                if (character === "\r" && text[index + 1] === "\n") index += 1;
            } else {
                value += character;
            }
        }
        if (quoted) throw new Error("A quoted cell is missing its closing quote.");
        endRow();
        return rows;
    }

    function parseList(value = "") {
        if (!value.trim() || value.trim() === "null") return [];
        if (!value.trimStart().startsWith("[")) return value.split("|").map(name => name.trim()).filter(Boolean);
        const names = JSON.parse(value);
        if (!Array.isArray(names) || names.some(name => typeof name !== "string")) {
            throw new Error("Use a list of names separated by | or a JSON array of strings.");
        }
        return names.map(name => name.trim()).filter(Boolean);
    }

    function throneUrl(value) {
        const input = value.trim();
        if (!input) return null;
        let url;
        try {
            url = new URL(input);
        } catch {
            throw new Error("Enter a public Throne item URL.");
        }
        const path = url.pathname.match(itemPath);
        if (url.protocol !== "https:" || !["throne.com", "www.throne.com"].includes(url.host)
            || url.username || url.password || !path) {
            throw new Error("Use the individual Throne link ending in /item/<item ID>.");
        }
        return "https://throne.com/" + path[1] + "/item/" + path[2].toLowerCase();
    }

    function wishKey(value) {
        return throneUrl(value)?.split("/").at(-1);
    }

    function readRows(text, existing = false) {
        const [header = [], ...body] = parseTable(text);
        const columns = header.map(name => name.trim().toLowerCase());
        const required = existing ? ["id", "updated_at", "title", "throne_url", "labels"] : ["title", "throne_url"];
        if (required.some(name => !columns.includes(name)) || new Set(columns).size !== columns.length) {
            throw new Error(existing
                ? "Use the CSV returned by the Supabase export query above."
                : "Include title and throne_url in the first row, with one column for each.");
        }
        if (!body.length) throw new Error("The file has headers but no gifts.");

        return body.map((values, index) => {
            if (values.length !== columns.length) {
                throw new Error("Row " + (index + 2) + " has a different number of columns than the header.");
            }
            const record = Object.fromEntries(columns.map((name, field) => [name, values[field]]));
            const title = record.title.trim();
            try {
                if (existing && (!uuid.test(record.id) || !record.updated_at.trim())) {
                    throw new Error("The exported ID or updated_at value is missing.");
                }
                const url = throneUrl(record.throne_url);
                if (!existing && !url) throw new Error("Add the Throne link for this gift.");
                const active = (record.active || "true").trim().toLowerCase();
                if (!["true", "false", "t", "f", "1", "0"].includes(active)) {
                    throw new Error("Use true or false for active.");
                }
                return {
                    id: existing ? record.id : null,
                    expected_updated_at: existing ? record.updated_at : null,
                    title,
                    description: record.description || "",
                    image_url: record.image_url || "",
                    throne_url: existing ? record.throne_url : url,
                    labels: forGift({
                        ...record,
                        tags: parseList(record.tags),
                        labels: record.labels?.trim() && record.labels.trim() !== "null"
                            ? parseList(record.labels)
                            : null
                    }),
                    source_stores: parseList(record.source_stores),
                    priority: record.priority || "3",
                    sort_order: record.sort_order || "0",
                    quantity_wanted: record.quantity_wanted || "1",
                    active: ["true", "t", "1"].includes(active)
                };
            } catch (error) {
                throw new Error("Row " + (index + 2) + " (" + (title || "untitled gift") + "): " + error.message);
            }
        });
    }

    function integer(value, name, minimum, maximum) {
        const number = Number(value);
        if (!/^-?\d+$/.test(String(value).trim()) || !Number.isSafeInteger(number)
            || number < minimum || number > maximum) {
            throw new Error(name + " needs a whole number from " + minimum + " to " + maximum + ".");
        }
        return number;
    }

    function checkedRow(row) {
        const title = row.title.trim();
        if (!title || [...title].length > 180) throw new Error("Use a title of 1–180 characters.");
        if ([...row.description].length > 1000) throw new Error("Keep the description to 1,000 characters.");
        const image = row.image_url.trim();
        if (image && !/^(?:https:\/\/|\/)/.test(image)) {
            throw new Error("Use a direct HTTPS image link or a site path beginning with /.");
        }
        const link = throneUrl(row.throne_url);
        if (!row.id && !link) throw new Error("A new Throne gift needs its item link.");
        const labels = uniqueLabels(row.labels);
        if (labels.some(name => name.length > 80)) throw new Error("Keep each label to 80 characters.");
        const stores = new Map(row.source_stores.map(name => [keyFor(name), name]));
        return {
            id: row.id,
            expected_updated_at: row.expected_updated_at,
            title,
            description: row.description,
            image_url: image || null,
            throne_url: link,
            labels,
            source_stores: [...stores.values()],
            priority: integer(row.priority, "Priority", 1, 3),
            sort_order: integer(row.sort_order, "Sort order", -2147483648, 2147483647),
            quantity_wanted: integer(row.quantity_wanted, "Quantity wanted", 1, 99),
            active: row.active
        };
    }

    function sqlFor(rows) {
        const data = JSON.stringify(rows, null, 2);
        let delimiter = "$gift_batch$";
        for (let index = 1; data.includes(delimiter); index += 1) {
            delimiter = "$gift_batch_" + index + "$";
        }
        return `-- Reviewed ASU gift changes
begin;

create temporary table gift_batch on commit drop as
select *
from jsonb_to_recordset(${delimiter}${data}${delimiter}::jsonb) as gift(
    id uuid, expected_updated_at timestamptz, title text, description text,
    image_url text, throne_url text, labels text[], source_stores text[],
    priority smallint, sort_order integer, quantity_wanted integer, active boolean
);

lock table public.support_items in share row exclusive mode;

do $check$
begin
    if exists (
        select 1 from gift_batch as gift
        where gift.id is not null and not exists (
            select 1 from public.support_items as item
            where item.id = gift.id and item.updated_at = gift.expected_updated_at
        )
    ) then
        raise exception 'An existing gift changed after export. Re-export your current gifts and review the batch.';
    end if;

    if exists (
        select 1 from gift_batch as gift
        join public.support_items as item
          on lower(right(rtrim(item.throne_url, '/'), 36)) = lower(right(gift.throne_url, 36))
        where gift.id is not null and item.id <> gift.id
    ) then
        raise exception 'A Throne gift URL is already assigned to another existing gift.';
    end if;
end;
$check$;

with edited as (
    update public.support_items as item
    set title = gift.title,
        description = gift.description,
        image_url = gift.image_url,
        throne_url = gift.throne_url,
        labels = gift.labels,
        source_stores = gift.source_stores,
        priority = gift.priority,
        sort_order = gift.sort_order,
        quantity_wanted = gift.quantity_wanted,
        active = gift.active
    from gift_batch as gift
    where item.id = gift.id
    returning item.id
), inserted as (
    insert into public.support_items (
        title, description, image_url, throne_url, labels, source_stores,
        priority, sort_order, quantity_wanted, active
    )
    select
        gift.title, gift.description, gift.image_url, gift.throne_url, gift.labels,
        gift.source_stores, gift.priority, gift.sort_order, gift.quantity_wanted, gift.active
    from gift_batch as gift
    where gift.id is null and not exists (
        select 1 from public.support_items as item
        where lower(right(rtrim(item.throne_url, '/'), 36)) = lower(right(gift.throne_url, 36))
    )
    on conflict (throne_url) do nothing
    returning id
)
select (select count(*) from inserted) as added,
       (select count(*) from edited) as edited,
       (select count(*) from gift_batch) -
           (select count(*) from inserted) - (select count(*) from edited) as skipped;

commit;
`;
    }

    globalThis.supportGiftBatch = Object.freeze({ checkedRow, exportQuery, parseList, readRows, sqlFor, wishKey });
})();
