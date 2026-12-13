(() => {
    const { keyFor, searchText, uniqueLabels } = globalThis.supportGiftLabels;
    const { checkedRow, exportQuery, readRows, sqlFor, wishKey } = globalThis.supportGiftBatch;
    const get = id => document.getElementById(id);
    const form = get("gift-form");
    const rowsList = get("gift-rows");
    const textFields = ["title", "description", "image_url", "throne_url", "priority", "sort_order", "quantity_wanted"];
    const rows = [];
    const knownLabels = new Map();
    let nextKey = 0;
    let current = null;

    get("export-query").value = exportQuery;

    function status(message, error = false) {
        get("status").textContent = message;
        get("status").toggleAttribute("data-error", error);
    }

    function isPending(row) {
        return !row.data.id || JSON.stringify(row.data) !== row.original;
    }

    function renderList() {
        const query = searchText(get("find-gift").value);
        const options = rows.filter(row => searchText([row.data.title, ...row.data.labels].join(" ")).includes(query))
            .map(row => {
                const prefix = !row.data.id ? "New · " : isPending(row) ? "Edited · " : "";
                return new Option(prefix + (row.data.title || "Untitled gift"), row.key);
            });
        const scroll = rowsList.scrollTop;
        rowsList.replaceChildren(...options);
        rowsList.value = current?.key || "";
        rowsList.scrollTop = scroll;
        get("workspace").hidden = !rows.length;
        const pending = rows.filter(isPending).length;
        get("pending-count").textContent = pending + (pending === 1 ? " gift ready to review" : " gifts ready to review");
        get("batch").hidden = !pending;
    }

    function renderLabels() {
        const labels = current.data.labels;
        const allNames = [...knownLabels.values()]
            .sort((first, second) => first.localeCompare(second));
        const assignedKeys = new Set(labels.map(keyFor));
        const options = allNames.filter(name => !assignedKeys.has(keyFor(name)))
            .map(name => new Option(name, name));
        get("label-picker").replaceChildren(new Option("Choose a label", ""), ...options);
        const chips = labels.map(name => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = name + " ×";
            button.setAttribute("aria-label", "Remove " + name);
            button.dataset.removeLabel = name;
            return button;
        });
        get("assigned-labels").replaceChildren(...chips);
    }

    function openRow(row) {
        current = row;
        form.hidden = !row;
        if (!row) return;

        const data = row.data;
        get("gift-heading").textContent = data.id ? "Edit gift" : "Review new gift";
        for (const name of textFields) form.elements.namedItem(name).value = data[name];
        form.elements.namedItem("active").checked = data.active;
        form.elements.namedItem("source_stores").value = data.source_stores.join(" | ");
        get("new-label").value = "";
        get("remove-gift").hidden = Boolean(data.id);
        renderLabels();
    }

    function markChanged() {
        get("sql-output").hidden = true;
        get("batch-sql").value = "";
        renderList();
    }

    function keyOrEmpty(row) {
        try {
            return wishKey(row.throne_url || "");
        } catch {
            return null; // An unfinished edit is checked before SQL is prepared.
        }
    }

    function registeredLabel(name) {
        const [canonical] = uniqueLabels([name]);
        if (!canonical) return "";
        const key = keyFor(canonical);
        if (!knownLabels.has(key)) knownLabels.set(key, canonical);
        return knownLabels.get(key);
    }

    function addRow(data) {
        data.labels = data.labels.map(registeredLabel);
        nextKey += 1;
        const row = { key: String(nextKey), original: JSON.stringify(data), data };
        rows.push(row);
        return row;
    }

    function load(text, existing) {
        const incoming = readRows(text, existing);
        const ids = new Set(rows.map(row => row.data.id).filter(Boolean));
        const wishes = new Set(rows.map(row => keyOrEmpty(row.data)).filter(Boolean));
        let skipped = 0;
        const added = [];
        for (const data of incoming) {
            const wish = keyOrEmpty(data);
            if (data.id ? ids.has(data.id) : wishes.has(wish)) {
                skipped += 1;
                continue;
            }
            if (data.id) ids.add(data.id);
            if (wish) wishes.add(wish);
            added.push(addRow(data));
        }
        if (added.length) {
            get("find-gift").value = "";
            openRow(added[0]);
            markChanged();
        }
        status(added.length + (existing ? " existing gifts loaded. " : " new gifts loaded. ")
            + (skipped ? skipped + " duplicate rows skipped." : ""));
    }

    function addLabel(value) {
        if (!current || !value.trim()) return;
        current.data.labels = uniqueLabels([...current.data.labels, registeredLabel(value)]);
        renderLabels();
        markChanged();
    }

    function prepare() {
        const pending = rows.filter(isPending);
        const batch = [];
        const wishes = new Set();
        for (const row of pending) {
            try {
                const data = checkedRow(row.data);
                const key = keyOrEmpty(data);
                if (key && wishes.has(key)) throw new Error("Two pending gifts use the same Throne link.");
                if (key) wishes.add(key);
                batch.push(data);
            } catch (error) {
                get("find-gift").value = "";
                openRow(row);
                renderList();
                status((row.data.title || "Untitled gift") + ": " + error.message, true);
                return;
            }
        }
        get("batch-sql").value = sqlFor(batch);
        get("sql-output").hidden = false;
        const edits = pending.filter(row => row.data.id).length;
        status("SQL ready for " + (pending.length - edits) + " new gifts and " + edits + " edits.");
        get("batch-sql").focus();
    }

    async function copy(field) {
        try {
            await navigator.clipboard.writeText(field.value);
            status("Copied.");
        } catch {
            field.focus();
            field.select();
            status("Press Command+C or Ctrl+C to copy the selected text.");
        }
    }

    function bindFile(id, existing) {
        get(id).addEventListener("change", async event => {
            const field = event.currentTarget;
            const file = field.files[0];
            if (!file) return;
            try {
                load(await file.text(), existing);
            } catch (error) {
                status(error.message, true);
            } finally {
                field.value = "";
            }
        });
    }

    bindFile("open-existing", true);
    bindFile("open-batch", false);
    get("load-batch").addEventListener("click", () => {
        try {
            load(get("paste-gifts").value, false);
        } catch (error) {
            status(error.message, true);
        }
    });
    get("add-gift").addEventListener("click", () => {
        get("find-gift").value = "";
        openRow(addRow({
            id: null, expected_updated_at: null, title: "", description: "", image_url: "", throne_url: "",
            labels: [], source_stores: [], priority: "3", sort_order: "0", quantity_wanted: "1", active: true
        }));
        markChanged();
        form.elements.namedItem("title").focus();
    });
    get("find-gift").addEventListener("input", renderList);
    rowsList.addEventListener("change", () => openRow(rows.find(row => row.key === rowsList.value)));
    get("label-picker").addEventListener("change", event => addLabel(event.target.value));
    get("assigned-labels").addEventListener("click", event => {
        const button = event.target.closest("button[data-remove-label]");
        if (!button || !current) return;
        current.data.labels = current.data.labels.filter(name => name !== button.dataset.removeLabel);
        renderLabels();
        get("label-picker").focus();
        markChanged();
    });
    get("add-label").addEventListener("click", () => {
        const field = get("new-label");
        addLabel(field.value);
        field.value = "";
        field.focus();
    });
    get("new-label").addEventListener("keydown", event => {
        if (event.key === "Enter") {
            event.preventDefault();
            get("add-label").click();
        }
    });
    get("remove-gift").addEventListener("click", () => {
        if (!current || current.data.id) return;
        const index = rows.indexOf(current);
        rows.splice(index, 1);
        openRow(rows[Math.min(index, rows.length - 1)]);
        markChanged();
        status("Removed from this batch.");
    });
    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("input", event => {
        if (!current) return;
        const field = event.target;
        if (textFields.includes(field.name)) current.data[field.name] = field.value;
        else if (field.name === "active") current.data.active = field.checked;
        else if (field.name === "source_stores") {
            current.data.source_stores = field.value.split("|").map(name => name.trim()).filter(Boolean);
        } else return;
        markChanged();
    });
    get("prepare-sql").addEventListener("click", prepare);
    get("copy-query").addEventListener("click", () => copy(get("export-query")));
    get("copy-sql").addEventListener("click", () => copy(get("batch-sql")));
})();
