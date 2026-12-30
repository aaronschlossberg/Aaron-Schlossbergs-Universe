import { supportManager } from "./support.js";
import { createBodyEditor } from "./body-editor.js";

const $ = id => document.getElementById(id);
const form = $("page-form");
const fields = [...form.querySelectorAll("[name]")];
const sectionButtons = [...document.querySelectorAll("[data-section]")];
const sectionInfo = {
    writings: { label: "Writings", type: "writing", add: "New writing" },
    info: { label: "Info Sprawlings", type: "info", add: "New Info Sprawling" },
    pages: { label: "Pages", type: "page", add: "New page" },
    drafts: { label: "Drafts" }
};
const typeName = { writing: "Writing", info: "Info Sprawling", page: "Page" };
const kindPath = { writing: "/writings/", info: "/projects/info-sprawlings/" };
const emptyPage = () => ({ data: null, draftRevision: null, revision: null, draftBase: null, exists: false, published: false });
const state = { section: "writings", catalog: null, current: null, route: "", type: "", dirty: false, busy: false, menu: null, order: null };
const bodyEditor = createBodyEditor($("page-body"), $("visual-editor"), { markDirty: setDirty, save: saveFromEditor });

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function action(text, call, className, label) {
    const button = element("button", className, text);
    button.type = "button";
    if (label) button.setAttribute("aria-label", label);
    button.addEventListener("click", call);
    return button;
}

function status(text, tone = "", commit = null) {
    $("notice-text").textContent = text;
    $("notice").dataset.tone = tone;
    const link = $("notice-commit");
    link.hidden = !commit;
    if (commit) link.href = commit.url;
    $("notice-sign-in").hidden = tone !== "sign-in";
}

async function api(viewOrInput, query = {}) {
    const reading = typeof viewOrInput === "string";
    const url = new URL("/admin/api", location.origin);
    if (reading) url.search = new URLSearchParams({ view: viewOrInput, ...query });
    const response = await fetch(url, reading ? { cache: "no-store" } : {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(viewOrInput)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
        const error = new Error(result?.error || "Site Desk could not reach the publishing service.");
        error.status = response.status;
        throw error;
    }
    return result;
}

function workPanel(id) {
    for (const name of ["selection", "editor", "ordering", "navigation", "journal", "support-manager"]) $(name).hidden = id !== name;
}

function canLeave() {
    return !state.dirty || window.confirm("Leave this view and discard the unsaved edits?");
}

async function run(operation) {
    if (state.busy) return;
    state.busy = true;
    $("workspace").inert = true;
    bodyEditor.setLocked(true);
    $("workspace").setAttribute("aria-busy", "true");
    try {
        await operation();
    } catch (error) {
        status(error.message, error.status === 401 ? "sign-in" : "error");
    } finally {
        state.busy = false;
        $("workspace").inert = false;
        bodyEditor.setLocked(false);
        $("workspace").removeAttribute("aria-busy");
    }
}

function renderCatalog() {
    const { section, catalog: content, route } = state;
    if (!sectionInfo[section] || !content) return;
    $("catalog-title").textContent = sectionInfo[section].label;
    $("new-entry").hidden = !sectionInfo[section].type;
    $("new-entry").textContent = sectionInfo[section].add || "";
    $("show-order").hidden = !["writings", "info"].includes(section);
    const term = $("catalog-search").value.trim().toLowerCase();
    const drafts = new Map(content.drafts.map(entry => [entry.route, entry]));
    const entries = content[section].filter(entry =>
        [entry.title, entry.route, drafts.get(entry.route)?.title].some(value => value?.toLowerCase().includes(term)));
    $("entries").replaceChildren(...entries.map(entry => {
        const button = action("", () => openPage(entry.route), "entry");
        if (entry.route === route) button.setAttribute("aria-current", "true");
        const title = drafts.get(entry.route)?.title || entry.title || "Untitled";
        const live = content.pages.find(page => page.route === entry.route);
        const publication = live?.published ? "Published" : live ? "Unpublished" : "";
        const label = drafts.has(entry.route) ? [publication, "Saved draft"].filter(Boolean).join(" · ") : publication;
        button.append(element("span", "entry-title", title), element("span", "entry-path", entry.route));
        if (label) button.append(element("span", "entry-status", label));
        const item = element("li");
        item.append(button);
        return item;
    }));
    const empty = $("empty-list");
    empty.hidden = Boolean(entries.length);
    empty.textContent = term ? "No matching pages." : section === "drafts" ? "No saved drafts." : "No pages in this section.";
}

async function reloadCatalog() {
    state.catalog = await api("catalog");
    renderCatalog();
}

function setDirty() {
    state.dirty = true;
    status("Unsaved changes");
}

function slugify(text) {
    return text.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
        .replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").slice(0, 80).replace(/^-|-$/g, "");
}

function newRoute() {
    const prefix = kindPath[state.type] || $("parent").value || "/";
    const slug = $("slug").value.trim();
    return { route: prefix + slug + "/", valid: /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) };
}

function showRoute() {
    const { route, valid } = newRoute();
    $("route-preview").textContent = valid ? route : "Enter a slug to set the page’s address.";
}

function showPageState() {
    const page = state.current;
    const live = page.published ? "Published" : page.exists ? "Unpublished" : "New page";
    $("page-state").textContent = page.draftRevision ? live + " · Saved draft" : live;
    const link = $("public-page");
    link.hidden = !state.route;
    link.textContent = state.route;
    if (state.route) link.href = state.route;
    $("discard").hidden = !page.draftRevision;
    $("unpublish").hidden = !page.published || !page.canUnpublish;
    $("publish").textContent = page.exists && !page.published ? "Republish" : "Publish";
    if (page.draftRevision && page.revision !== page.draftBase) {
        status("The published source changed after this draft was saved. Copy your changes before reopening the current page.", "error");
    }
}

function showEditor(page, route, type, { preserveBodyHistory = false } = {}) {
    state.current = page;
    state.route = route;
    state.type = page.data?.type || type;
    state.dirty = false;
    form.reset();
    for (const field of fields) {
        const value = page.data?.[field.name];
        if (field.type === "checkbox") field.checked = value !== false;
        else field.value = value ?? "";
    }
    bodyEditor.reset({ preserveHistory: preserveBodyHistory });
    if (!page.data && state.type === "writing") form.elements.writingTypes.value = "essay";

    $("editor-title").textContent = page.data?.title || "New " + typeName[state.type].toLowerCase();
    $("new-address").hidden = Boolean(route);
    $("parent-field").hidden = state.type !== "page";
    $("parent").replaceChildren(...state.catalog.pages.filter(p => p.published && p.route.endsWith("/")
        && !/^\/(?:writings|compendium)(?:\/|$)/.test(p.route)
        && p.route !== kindPath.info)
        .map(page => new Option(page.title + " (" + page.route + ")", page.route)));
    $("slug").value = "";
    delete $("slug").dataset.manual;
    showRoute();
    $("body-field").hidden = page.data?.body === null;
    $("collection-fields").hidden = state.type === "page";
    $("collection-fields").open = !page.exists;
    $("page-metadata").open = !page.exists || page.data?.body === null;
    $("collection-title").textContent = state.type === "info" ? "Knowledge details" : "Writing details";
    $("tags-label").firstElementChild.textContent = state.type === "info" ? "Topics, separated by commas" : "Tags, separated by commas";
    for (const field of form.querySelectorAll("[data-kind]")) field.hidden = field.dataset.kind !== state.type;
    workPanel("editor");
    status("");
    showPageState();
    renderCatalog();
}

function openPage(route) {
    if (!canLeave()) return;
    return run(async () => {
        status("Opening page…");
        const page = await api("page", { route });
        if (!page.data) throw new Error("This page has no saved source or draft.");
        showEditor(page, route, page.data.type);
        $("editor-title").setAttribute("tabindex", "-1");
        $("editor-title").focus();
    });
}

function formData() {
    return {
        type: state.type,
        ...Object.fromEntries(fields.map(field => [field.name, field.type === "checkbox"
            ? field.checked : field.name === "body" && $("body-field").hidden ? null : field.value]))
    };
}

async function saveDraft() {
    const target = state.route ? { route: state.route, valid: true } : newRoute();
    if (!target.valid) {
        $("slug").focus();
        throw new Error("Enter a URL slug using lowercase letters, numbers, and hyphens.");
    }
    const current = state.current;
    const value = formData();
    const page = await api({
        action: "save", route: target.route, value,
        revision: current.draftRevision ? current.draftBase : current.revision,
        draftRevision: current.draftRevision
    });
    showEditor(page, target.route, state.type, { preserveBodyHistory: true });
    return page;
}

function resultStatus(result, message) {
    if (result.commit) status(message + " Netlify will deploy this commit.", "", result.commit);
    else status("GitHub already has these changes.");
}

function move(items, index, direction, render) {
    const destination = index + direction;
    [items[index], items[destination]] = [items[destination], items[index]];
    setDirty();
    render(destination);
}

function arrows(items, index, label, render) {
    const controls = element("div", "row-controls");
    for (const [direction, title, glyph] of [[-1, "up", "↑"], [1, "down", "↓"]]) {
        const button = action(glyph, () => move(items, index, direction, render), "", "Move " + label + " " + title);
        button.disabled = direction < 0 ? index === 0 : index === items.length - 1;
        controls.append(button);
    }
    return controls;
}

function renderOrder(focusIndex) {
    const names = state.order;
    $("order-title").textContent = "Order " + sectionInfo[state.section].label;
    $("order-rows").replaceChildren(...names.map((entry, index) => {
        const item = element("li", "order-row");
        const info = element("div");
        info.append(element("strong", "", entry.title), element("p", "entry-path", entry.route + (entry.published ? "" : " · Unpublished")));
        item.append(info, arrows(names, index, entry.title, renderOrder));
        return item;
    }));
    if (focusIndex !== undefined) {
        const target = $("order-rows").children[focusIndex]?.querySelector("button:not([disabled])");
        target?.focus();
    }
}

const newLink = () => ({ label: "", href: "", children: [] });

function renderMenu() {
    function rows(items, depth) {
        return items.map((item, index) => {
            const row = element("li", "nav-row");
            const values = element("div", "field-pair");
            for (const [name, title] of [["label", "Label"], ["href", "Destination URL"]]) {
                const label = element("label", "", title);
                const input = element("input");
                input.value = item[name];
                input.maxLength = name === "label" ? 100 : 400;
                if (name === "href") input.placeholder = "/writings/";
                input.addEventListener("input", () => { item[name] = input.value; setDirty(); });
                label.append(input);
                values.append(label);
            }

            const controls = arrows(items, index, item.label || "link", () => renderMenu());
            controls.classList.add("nav-controls");
            controls.append(action("Remove", () => { items.splice(index, 1); setDirty(); renderMenu(); }, "quiet danger",
                "Remove " + (item.label || "link")));
            if (depth === 0) {
                controls.append(action("Add dropdown link", () => { item.children.push(newLink()); setDirty(); renderMenu(); }));
            }
            row.append(values, controls);
            if (item.children.length) {
                const list = element("ol", "ordered-list");
                list.append(...rows(item.children, 1));
                row.append(list);
            }
            return row;
        });
    }
    $("nav-rows").replaceChildren(...rows(state.menu.links, 0));
}

let archive;
const journalForm = $("journal-form");
const field = key => journalForm.elements.namedItem(key);
const journalList = $("journal-list");
function openJournal(data, id = "") {
    archive = data;
    journalList.replaceChildren(new Option("New entry",""), ...data.rows.filter(r=>r.type==="Development").map(r =>
        new Option((r.published ? "" : "Draft · ") + r.date + " · " + (/^\d+$/.test(r.id) ? "#" + r.id + " · " : "") + r.title,r.id)));
    journalList.value = id;
    editJournal();
}
function editJournal() {
    const row = archive.rows.find(r=>r.id === journalList.value);
    const today = new Date().toLocaleDateString("sv-SE",{timeZone:"America/New_York"});
    journalForm.reset();
    for (const input of journalForm.elements) {
        if (input.name) input.value = row?.[input.name] ?? "";
    }
    field("published").checked = Boolean(row?.published);
    field("id").readOnly = Boolean(row);
    field("type").value = "Development";
    field("area").value = row?.area || "Sitewide";
    field("date").value = row?.date || today;
    $("journal-remove").hidden = !row;
    state.dirty = false;
}
function choices(id,items) {
    $(id).replaceChildren(...items.map(text=>{
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = text;
        label.append(box,text);
        return label;
    }));
}
function selected(id) {
    return [...$(id).querySelectorAll("input:checked")].map(box=>"• " + box.value).join("\n");
}
journalList.onchange = () => {
    if (canLeave()) { editJournal(); status(""); }
    else journalList.value = field("id").readOnly ? field("id").value : "";
};
journalForm.oninput = event => { if (event.target.name) setDirty(); };
$("journal-log").oninput = event => choices("journal-commits",event.target.value.split("\n").filter(Boolean));
const caption = $("journal-caption");
caption.oninput = () => { $("journal-count").textContent = Array.from(caption.value).length + " characters"; };
$("journal-caption-build").onclick = () => {
    caption.value = [field("summary").value,selected("journal-commits")].filter(Boolean).join("\n\n");
    caption.oninput();
};
$("journal-copy").onclick = () => run(async()=>{
    await navigator.clipboard.writeText(caption.value);
    status("Caption copied.");
});
function saveJournal(remove) {
    const row = {...archive.rows.find(r=>r.id===journalList.value), ...Object.fromEntries(new FormData(journalForm))};
    row.id ||= slugify(row.title);
    row.published = field("published").checked;
    if (!confirm(remove ? "Delete this entry and commit to GitHub?" : "Commit this entry to GitHub and trigger a build?")) return;
    run(async()=>{
        const result = await api({ action:"journal",revision:archive.revision,original:journalList.value,row,remove });
        openJournal(result,remove ? "" : row.id);
        resultStatus(result,"Site Updates saved.");
    });
}
journalForm.onsubmit = event => { event.preventDefault(); saveJournal(false); };
$("journal-remove").onclick = () => saveJournal(true);

const manager = supportManager({ api, state, canLeave, run, setDirty, status, resultStatus });

async function showSection(section) {
    const support = section === "support";
    const journal = section === "journal";
    if (journal) openJournal(await api("journal"));
    const menu = section === "navigation" ? await api("navigation") : null;
    state.section = section;
    state.menu = menu;
    state.route = "";
    state.dirty = false;
    $("catalog").hidden = Boolean(menu || journal || support);
    $("workspace").classList.toggle("menu-only", Boolean(menu || journal || support));
    $("catalog-search").value = "";
    for (const button of sectionButtons) {
        if (button.dataset.section === section) button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
    }
    if (menu) renderMenu();
    workPanel(support ? "support-manager" : journal ? "journal" : menu ? "navigation" : "selection");
    renderCatalog();
    status("");
    if (support) await manager.enter();
}

for (const button of sectionButtons) {
    button.addEventListener("click", () => {
        if (button.dataset.section !== state.section && !state.busy && canLeave()) {
            run(() => showSection(button.dataset.section));
        }
    });
}
$("catalog-search").addEventListener("input", renderCatalog);
$("new-entry").addEventListener("click", () => {
    if (canLeave()) {
        showEditor(emptyPage(), "", sectionInfo[state.section].type);
        form.elements.title.focus();
    }
});
$("show-order").addEventListener("click", () => {
    if (!canLeave()) return;
    state.order = [...state.catalog[state.section]];
    state.dirty = false;
    state.route = "";
    renderCatalog();
    renderOrder();
    workPanel("ordering");
    status("");
});
$("publish-order").addEventListener("click", () => run(async () => {
    status("Saving the collection order…");
    const result = await api({
        action: "order", collection: state.section,
        routes: state.order.map(entry => entry.route), revision: state.catalog.orderRevision
    });
    state.dirty = false;
    await reloadCatalog();
    resultStatus(result, "Order saved to GitHub.");
}));
$("add-nav").addEventListener("click", () => {
    state.menu.links.push(newLink());
    setDirty();
    renderMenu();
    $("nav-rows").lastElementChild?.querySelector("input")?.focus();
});
$("publish-nav").addEventListener("click", () => run(async () => {
    status("Saving the menu…");
    const result = await api({ action: "navigation", ...state.menu });
    state.dirty = false;
    state.menu = await api("navigation");
    renderMenu();
    resultStatus(result, "Menu saved to GitHub.");
}));

form.addEventListener("submit", event => event.preventDefault());
form.addEventListener("input", event => {
    if (!state.route && event.target === form.elements.title && !$("slug").dataset.manual) {
        $("slug").value = slugify(event.target.value);
    }
    if (event.target === $("slug")) $("slug").dataset.manual = "true";
    if (!state.route) showRoute();
    setDirty();
});
for (const button of document.querySelectorAll("[data-editor-view]")) {
    button.addEventListener("click", () => bodyEditor.show(button.dataset.editorView));
}
function saveFromEditor() {
    return run(async () => {
        status("Saving private draft…");
        const page = await saveDraft();
        await reloadCatalog();
        if (page.draftBase === page.revision) status("Draft saved.");
    });
}
$("save-draft").addEventListener("click", saveFromEditor);
$("publish").addEventListener("click", () => run(async () => {
    if (!form.elements.title.value.trim() || !form.elements.description.value.trim()) {
        $("page-metadata").open = true;
        throw new Error("Enter a title and a search description before publishing.");
    }
    status("Saving the draft and publishing…");
    const page = state.dirty || !state.current.draftRevision ? await saveDraft() : state.current;
    const route = state.route;
    const result = await api({ action: "publish", route, draftRevision: page.draftRevision });
    state.dirty = false;
    showEditor(await api("page", { route }), route, state.type);
    await reloadCatalog();
    if (!result.draftClosed) {
        status("GitHub saved the publication. A separate saved draft is still available.", "", result.commit);
    } else {
        resultStatus(result, "Publication saved to GitHub.");
    }
}));
$("discard").addEventListener("click", () => {
    if (!window.confirm("Discard the saved draft?")) return;
    run(async () => {
        const page = await api({ action: "discard", route: state.route, draftRevision: state.current.draftRevision });
        state.dirty = false;
        if (page.data) showEditor(page, state.route, state.type);
        else await showSection(state.section);
        await reloadCatalog();
        status("Draft discarded.");
    });
});
$("unpublish").addEventListener("click", () => {
    if (!window.confirm("Unpublish this page when Netlify deploys the next build?")) return;
    run(async () => {
        const route = state.route;
        const result = await api({ action: "unpublish", route, revision: state.current.revision });
        if (state.dirty) {
            state.current.published = false;
            showPageState();
        } else {
            showEditor(await api("page", { route }), route, state.type);
        }
        await reloadCatalog();
        resultStatus(result, "Unpublish saved to GitHub.");
    });
});
$("sign-out").addEventListener("submit", event => { if (!canLeave()) event.preventDefault(); });
window.addEventListener("beforeunload", event => {
    if (state.dirty) event.preventDefault();
});
document.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && !$("editor").hidden) {
        event.preventDefault();
        saveFromEditor();
    }
});

try {
    await api("session");
    $("login").hidden = true;
    $("sign-out").hidden = false;
    $("desk").hidden = false;
    await run(async () => {
        status("Loading pages…");
        await reloadCatalog();
        status("");
    });
} catch (error) {
    const signIn = new URLSearchParams(location.search).get("sign-in");
    $("login-copy").textContent = error.status === 503
        ? "Site Desk is waiting for its Google sign-in and GitHub publishing settings."
        : signIn === "denied" ? "This Google account does not have access. Choose the account configured for this site."
        : signIn === "expired" ? "Sign-in could not be completed. Start again with Google."
        : error.status === 401 ? "Sign in to edit and publish pages for Aaron Schlossberg’s Universe." : error.message;
    $("sign-in").hidden = ![401, 403].includes(error.status);
    if (signIn) history.replaceState(null, "", location.pathname);
}
