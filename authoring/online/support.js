const $ = id => document.getElementById(id);
const { forGift, searchText, uniqueLabels } = globalThis.supportGiftLabels;
const split = raw => raw.split("|").map(value => value.trim()).filter(Boolean);
const category = row => row.deleted_at ? "Trash" : row.active ? "Active" : "Inactive";

export function supportManager({ api, state, canLeave, run, setDirty, status, resultStatus }) {
    const form = $("manager-form");
    const field = name => form.elements.namedItem(name);
    const search = $("manager-search");
    const filter = $("manager-filter");
    const message = form.querySelector(".manager-result");
    const picker = $("gift-label-picker");
    const tools = [...document.querySelectorAll("[data-support-tool]")];
    let data, section, gift, current;

    function highlightTool(name) {
        for (const button of tools) {
            if (button.dataset.supportTool === name) button.setAttribute("aria-current", "true");
            else button.removeAttribute("aria-current");
        }
    }

    // Keep both tools reachable even if the first service is unavailable.
    async function enter() {
        const preferred = section || "gifts";
        section = null;
        highlightTool(null);
        $("manager-content").hidden = $("manager-links").hidden = true;
        $("manager-help").textContent = "Select a tool to manage the Support page.";
        await open(preferred);
    }

    for (const button of tools) {
        button.addEventListener("click", () => {
            const name = button.dataset.supportTool;
            if (!state.busy && section !== name && canLeave()) run(() => open(name));
        });
    }

    function renderList() {
        const term = searchText(search.value);
        const matches = data.rows.filter(row => {
            if (filter.value !== "All" && category(row) !== filter.value) return false;
            const values = [row.title, row.description, row.throne_url, row.handle, row.url,
                ...(row.source_stores || []), ...(gift ? forGift(row) : [])];
            return searchText(values.join(" ")).includes(term);
        });
        $("manager-empty").hidden = matches.length > 0;
        $("manager-list").replaceChildren(...matches.map(row => {
            const li = document.createElement("li");
            const button = document.createElement("button");
            button.className = "entry";
            button.type = "button";
            if (row.id === current?.id) button.setAttribute("aria-current", "true");
            const title = document.createElement("span");
            title.className = "entry-title";
            title.textContent = row.title;
            const detail = document.createElement("span");
            detail.className = "entry-status";
            detail.textContent = [category(row), gift ? "Priority " + row.priority : "", "Order " + row.sort_order].filter(Boolean).join(" · ");
            button.append(title, detail);
            button.onclick = () => {
                if (canLeave()) {
                    edit(row);
                    status("");
                    if (matchMedia("(max-width: 780px)").matches) form.scrollIntoView({ block: "start" });
                }
            };
            li.append(button);
            return li;
        }));
    }

    function preview() {
        const title = field("title").value.trim();
        const url = field(gift ? "throne_url" : "url").value.trim();
        const auto = gift && field("auto").checked;
        field("labels").disabled = auto;
        picker.disabled = auto;
        $("gift-auto").hidden = !auto;
        if (auto) {
            const names = forGift({ ...current, labels: null, title, description: field("description").value });
            $("gift-auto").textContent = names.join(" · ") || "No automatic labels";
        }
        const link = $("manager-link");
        link.hidden = true;
        link.removeAttribute("href");
        if (/^https:\/\//i.test(url) && URL.canParse(url)) {
            const target = new URL(url);
            if (!target.username && !target.password) {
                link.href = target.href;
                link.textContent = "Check " + target.host;
                link.hidden = false;
            }
        }
        $("manager-preview").hidden = gift;
        if (gift) return;
        $("manager-initial").textContent = Array.from(title)[0]?.toUpperCase() || "•";
        $("manager-preview-title").textContent = title || "Service name";
        $("manager-copy").textContent = field("description").value;
        $("manager-handle").textContent = field("handle").value;
        const fallback = url ? "Tip with " + (title || "…") : "Copy payment ID";
        field("button").placeholder = fallback;
        $("manager-button").textContent = field("button").value.trim() || fallback;
    }

    function edit(row) {
        current = row;
        state.dirty = false;
        message.textContent = "";
        renderList();
        $("manager-select").hidden = Boolean(row);
        form.hidden = !row;
        if (!row) return;
        const adding = !row.id;
        const trash = Boolean(row.deleted_at);
        form.reset();
        $("manager-fields").disabled = trash;
        for (const control of form.elements) {
            if (!control.name) continue;
            if (control.type === "checkbox") control.checked = Boolean(row[control.name]);
            else control.value = Array.isArray(row[control.name]) ? row[control.name].join(" | ") : row[control.name] ?? "";
        }
        field("auto").checked = row.labels === null;
        field("throne_url").required = gift && (adding || Boolean(row.throne_url));
        $("gift-link-hint").textContent = field("throne_url").required
            ? "Use the public item link. Tracking parameters are removed on save."
            : "Leave blank to retain this gift’s original retailer links.";
        $("manager-item").textContent = adding ? (gift ? "New gift" : "New tip card") : row.title + " · " + category(row);
        $("manager-save").hidden = trash;
        $("manager-save").textContent = gift ? "Save gift" : "Publish card";
        $("manager-toggle").hidden = adding;
        $("manager-toggle").textContent = row.active ? "Deactivate" : "Restore";
        $("manager-remove").hidden = adding;
        $("manager-remove").textContent = gift ? (trash ? "Delete permanently" : "Move to Trash") : "Delete card";
        preview();
    }

    function load(result, selected) {
        data = result;
        const filters = gift ? ["All", "Active", "Inactive", "Trash"] : ["All", "Active", "Inactive"];
        const previous = filter.value;
        filter.replaceChildren(...filters.map(name => {
            const count = data.rows.filter(row => name === "All" || category(row) === name).length;
            return new Option(name + " (" + count + ")", name);
        }));
        if (filters.includes(previous)) filter.value = previous;
        const row = data.rows.find(row => row.id === selected);
        if (row && filter.value !== "All" && filter.value !== category(row)) filter.value = category(row);
        if (row) search.value = "";
        if (row && filter.value === "All" && row.deleted_at) filter.value = "Trash";
        if (gift) {
            const names = uniqueLabels(data.rows.flatMap(forGift)).sort((a, b) => a.localeCompare(b));
            picker.replaceChildren(new Option("Add an existing label…", ""), ...names.map(name => new Option(name, name)));
        }
        edit(row);
    }

    async function open(name) {
        status("Loading " + (name === "gifts" ? "gifts" : "tip cards") + "…");
        const result = await api(name);
        section = name;
        gift = name === "gifts";
        search.value = "";
        filter.replaceChildren();
        highlightTool(name);
        $("manager-content").hidden = $("manager-links").hidden = false;
        $("manager-help").textContent = gift
            ? "Changes appear on Support after a refresh. Manage the wish itself on Throne separately."
            : "Each change creates a GitHub commit. The cards update when Netlify deploys it.";
        $("manager-throne").hidden = !gift;
        $("manager-public").href = "/support/#" + (gift ? "gift-list" : "leave-a-tip");
        $("manager-name").textContent = gift ? "Gift title" : "Service name";
        $("manager-image").textContent = gift ? "Image URL or site path" : "Logo URL or site path (optional, defaults to the first letter)";
        $("manager-order").textContent = gift
            ? "Gifts appear by priority, then lowest sort order, then title."
            : "Lower numbers appear first. The preview shows the wording with an initial in place of the logo.";
        $("manager-add").textContent = gift ? "Add gift" : "Add card";
        field("title").maxLength = gift ? 180 : 80;
        field("description").maxLength = gift ? 1000 : 400;
        $("gift-link").hidden = field("throne_url").disabled = !gift;
        $("gift-fields").hidden = $("gift-fields").disabled = !gift;
        $("tip-fields").hidden = $("tip-fields").disabled = gift;
        load(result);
        status("");
    }

    function values() {
        const row = Object.fromEntries(new FormData(form));
        row.active = field("active").checked;
        row.sort_order = Number(row.sort_order);
        if (gift) {
            row.priority = Number(row.priority);
            row.quantity_wanted = Number(row.quantity_wanted);
            row.labels = field("auto").checked ? null : uniqueLabels(split(row.labels));
            row.source_stores = split(row.source_stores);
            delete row.auto;
        }
        return row;
    }

    function change(op) {
        const save = op === "add" || op === "edit";
        const row = save ? values() : current;
        const title = "“" + row.title + "”";
        let question = {
            trash: "Move " + title + " to Trash? This removes it from Support only.",
            purge: "Permanently delete " + title + " and its linked store URLs? This cannot be undone.",
            delete: "Delete " + title + " from the tip cards?",
            restore: "Restore " + title + " to the active list?",
            deactivate: "Deactivate " + title + " and hide it from Support?"
        }[op];
        if (!gift) {
            if (save) {
                if (!row.url.trim() && !row.handle.trim()) {
                    message.textContent = "Enter a payment URL or public payment ID.";
                    return;
                }
                question = (row.active ? "Publish " : "Save inactive card ") + title + "?";
            }
            question += "\n\n" + [row.url, row.handle].filter(Boolean).join("\n") + "\nThis change will be committed to GitHub.";
        }
        if (question && !confirm((!save && state.dirty ? "Discard your unsaved changes?\n\n" : "") + question)) return;
        run(async () => {
            status(gift ? "Updating gifts…" : "Saving tip cards to GitHub…");
            message.textContent = "Saving…";
            try {
                const result = await api({
                    action: section, op, id: current.id, revision: gift ? current.updated_at : data.revision,
                    ...(save && { row })
                });
                load(result, result.selected);
                const text = gift ? (op === "purge" ? "Gift permanently deleted." : "Gift list updated. Refresh Support to check it.")
                    : result.commit ? "Tip cards saved. Waiting for Netlify to deploy." : "No changes.";
                message.textContent = text;
                if (gift) status(text);
                else resultStatus(result, "Tip cards saved.");
            } catch (error) {
                message.textContent = error.message;
                throw error;
            }
        });
    }

    search.oninput = filter.onchange = renderList;
    $("manager-reload").onclick = () => {
        if (canLeave()) run(async () => { await open(section); status("Reloaded."); });
    };
    $("manager-add").onclick = () => {
        if (!canLeave()) return;
        status("");
        edit({ active: true, quantity_wanted: 1, priority: 3, labels: [], sort_order: gift ? 0 :
            Math.min(2147483647, data.rows.reduce((max, row) => Math.max(max, row.sort_order), 0) + 10) });
        field("title").focus();
    };
    picker.onchange = () => {
        if (!picker.value) return;
        field("labels").value = uniqueLabels([...split(field("labels").value), picker.value]).join(" | ");
        picker.value = "";
        setDirty();
    };
    form.oninput = () => { setDirty(); message.textContent = ""; preview(); };
    form.onsubmit = event => { event.preventDefault(); change(current.id ? "edit" : "add"); };
    $("manager-toggle").onclick = () => change(current.active ? "deactivate" : "restore");
    $("manager-remove").onclick = () => change(!gift ? "delete" : current.deleted_at ? "purge" : "trash");
    $("manager-reset").onclick = () => { if (canLeave()) { edit(null); status(""); } };
    return { enter };
}
