(() => {
    const itemsHost = document.querySelector("[data-support-items]");

    if (!itemsHost) return;

    const STORAGE_KEY = "asu-support-claims-v1";
    const GIFT_BATCH_SIZE = 12;
    const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const { forGift, keyFor, searchText, labelSearchText } = globalThis.supportGiftLabels;
    const ui = {
        status: document.querySelector("[data-support-status]"),
        empty: document.querySelector("[data-support-empty]"),
        emptyTitle: document.querySelector("[data-support-empty-title]"),
        emptyCopy: document.querySelector("[data-support-empty-copy]"),
        controls: document.querySelector("[data-support-controls]"),
        retailerInstructions: document.querySelector("[data-support-retailer-instructions]"),
        search: document.querySelector("[data-support-search]"),
        labelFilters: document.querySelector("[data-support-label-filters]"),
        labelToggle: document.querySelector("[data-support-label-filters] summary"),
        labelCount: document.querySelector("[data-support-label-count]"),
        labelSearch: document.querySelector("[data-support-label-search]"),
        labelOptions: document.querySelector("[data-support-label-options]"),
        labelEmpty: document.querySelector("[data-support-label-empty]"),
        storeFilter: document.querySelector("[data-support-store-filter]"),
        store: document.querySelector("[data-support-store]"),
        resultCount: document.querySelector("[data-support-result-count]"),
        activeLabels: document.querySelector("[data-support-active-labels]"),
        clear: document.querySelector("[data-support-clear]"),
        showMore: document.querySelector("[data-support-show-more]"),
        copySite: document.querySelector("[data-support-copy-site]"),
        shareFallback: document.querySelector("[data-support-share-fallback]"),
        shareUrl: document.querySelector("[data-support-share-url]"),
        claimsSection: document.querySelector("[data-support-claims-section]"),
        claims: document.querySelector("[data-support-claims]"),
        dialog: document.querySelector("[data-support-dialog]"),
        dialogTitle: document.querySelector("[data-support-dialog-title]"),
        dialogCopy: document.querySelector("[data-support-dialog-copy]"),
        dialogLinks: document.querySelector("[data-support-dialog-links]"),
        confirm: document.querySelector("[data-support-confirm]"),
        release: document.querySelector("[data-support-release]"),
        toast: document.querySelector("[data-support-toast]")
    };
    const state = {
        apiUrl: "",
        items: [],
        claims: [],
        activeClaim: null,
        labelNames: new Map(),
        selectedLabels: new Set(),
        visibleLimit: GIFT_BATCH_SIZE
    };
    let toastTimer = 0;

    function makeElement(tag, className, text) {
        const element = document.createElement(tag);

        if (className) element.className = className;
        if (typeof text === "string") element.textContent = text;

        return element;
    }

    function safeUrl(value, { allowLocal = false } = {}) {
        if (typeof value !== "string" || !value.trim()) return null;

        try {
            const url = new URL(value, window.location.origin);
            const localHttp =
                allowLocal &&
                url.protocol === "http:" &&
                ["localhost", "127.0.0.1"].includes(url.hostname);

            if (url.protocol !== "https:" && !localHttp) return null;

            return url.href;
        } catch {
            return null;
        }
    }

    function setStatus(message, type = "loading") {
        ui.status.hidden = false;
        ui.status.dataset.status = type;
        ui.status.textContent = message;
    }

    function clearStatus() {
        ui.status.hidden = true;
        ui.status.removeAttribute("data-status");
        ui.status.textContent = "";
    }

    function showToast(message) {
        window.clearTimeout(toastTimer);
        ui.toast.textContent = message;
        ui.toast.hidden = false;
        toastTimer = window.setTimeout(() => {
            ui.toast.hidden = true;
        }, 5200);
    }

    async function copySiteLink() {
        const canonical = document.querySelector('link[rel="canonical"]');
        const url = new URL("/", canonical?.href || document.baseURI).href;

        try {
            await navigator.clipboard.writeText(url);
            ui.shareFallback.hidden = true;
            showToast("Site link copied.");
        } catch {
            ui.shareUrl.value = url;
            ui.shareFallback.hidden = false;
            ui.shareUrl.focus();
            ui.shareUrl.select();
            showToast("Copy the selected link.");
        }
    }

    function readStoredTokens() {
        try {
            const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");

            if (!Array.isArray(parsed)) return [];

            return [...new Set(parsed.filter(token =>
                typeof token === "string" && UUID_PATTERN.test(token)
            ))].slice(0, 20);
        } catch {
            return [];
        }
    }

    function writeStoredTokens(tokens) {
        const unique = [...new Set(tokens.filter(token => UUID_PATTERN.test(token)))].slice(0, 20);

        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(unique));
        } catch {
            // A privacy setting may block local storage. The reservation still exists.
        }
    }

    function rememberToken(token) {
        writeStoredTokens([...readStoredTokens(), token]);
    }

    function forgetToken(token) {
        writeStoredTokens(readStoredTokens().filter(value => value !== token));
    }

    async function callRegistry(body) {
        const options = body
            ? {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
                cache: "no-store"
            }
            : { method: "GET", cache: "no-store" };
        const response = await fetch(state.apiUrl, options);
        const payload = await response.json().catch(() => ({}));

        if (!response.ok) {
            const error = new Error(
                payload?.error?.message ||
                "The gift list could not complete that request."
            );
            error.code = payload?.error?.code || "REGISTRY_REQUEST_FAILED";
            throw error;
        }

        return payload;
    }

    function formatPrice(cents, currency = "USD") {
        if (!Number.isInteger(cents) || cents < 0) return "Price varies";

        try {
            return new Intl.NumberFormat("en-US", {
                style: "currency",
                currency,
                maximumFractionDigits: 2
            }).format(cents / 100);
        } catch {
            return `$${(cents / 100).toFixed(2)}`;
        }
    }

    function minimumPrice(links) {
        const prices = links
            .filter(link => Number.isInteger(link.price_cents) && link.price_cents >= 0)
            .map(link => ({ cents: link.price_cents, currency: link.currency || "USD" }))
            .sort((first, second) => first.cents - second.cents);

        return prices[0] || null;
    }

    function priorityLabel(priority) {
        if (priority === 1) return "Most wanted";
        if (priority === 2) return "Would love";
        return "";
    }

    function imageForItem(item) {
        const media = makeElement("div", "support-gift-media");
        const imageUrl = safeUrl(item.image_url, { allowLocal: true });

        function showPlaceholder() {
            media.replaceChildren(
                makeElement(
                    "span",
                    "support-gift-placeholder",
                    item.title.trim().charAt(0).toUpperCase() || "?"
                )
            );
        }

        if (!imageUrl) {
            showPlaceholder();
            return media;
        }

        const image = document.createElement("img");
        image.src = imageUrl;
        image.alt = item.title;
        image.loading = "lazy";
        image.decoding = "async";
        image.addEventListener("error", showPlaceholder, { once: true });
        media.append(image);

        return media;
    }

    function giftStores(item) {
        const labels = item.throne_url
            ? item.source_stores
            : (item.links || []).map(link => link.retailer);
        const stores = new Map();

        for (const name of Array.isArray(labels) ? labels : []) {
            if (typeof name !== "string") continue;
            const label = name.trim().replace(/\s+/g, " ");
            const key = label.toLowerCase();
            if (key && !stores.has(key)) stores.set(key, label);
        }

        return stores;
    }

    function createGiftFooter(item, throneUrl) {
        const footer = makeElement("div", "support-gift-footer");

        if (throneUrl) {
            const link = makeElement("a", "support-button support-button-primary", "View Gift on Throne");
            link.href = throneUrl;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.setAttribute("aria-label", `View Gift on Throne — ${item.title}`);
            footer.append(link);
            return footer;
        }

        const priceGroup = makeElement("div");
        const price = minimumPrice(item.links || []);
        const priceText = price
            ? `From ${formatPrice(price.cents, price.currency)}`
            : "Price varies";
        const priceElement = makeElement("p", "support-gift-price", priceText);
        const quantity = makeElement(
            "p",
            "support-gift-quantity",
            Number(item.available_quantity) > 1
                ? `${item.available_quantity} still available`
                : "1 available"
        );
        const reserve = makeElement(
            "button",
            "support-button support-button-primary",
            "Reserve Gift"
        );

        reserve.type = "button";
        reserve.addEventListener("click", () => reserveItem(item, reserve));
        priceGroup.append(priceElement, quantity);
        footer.append(priceGroup, reserve);
        return footer;
    }

    function createGiftCard(item) {
        const card = makeElement("article", "support-gift-card");
        const content = makeElement("div", "support-gift-content");
        const chips = item.labels.slice(0, 2).map(label => makeElement("span", "support-chip", label));
        const priority = priorityLabel(Number(item.priority));
        if (priority) chips.unshift(makeElement("span", "support-chip support-chip-priority", priority));
        if (chips.length) {
            const meta = makeElement("div", "support-gift-meta");
            meta.append(...chips);
            content.append(meta);
        }

        const title = makeElement("h3", "", item.title);
        const qualifier = item.title.match(/\((?:size\s+[^()]+|case only)\)$/i);
        if (qualifier) {
            title.replaceChildren(
                item.title.slice(0, qualifier.index),
                makeElement("span", "support-gift-qualifier", qualifier[0])
            );
        }
        content.append(title);
        if (item.description) {
            content.append(makeElement("p", "support-gift-description", item.description));
        }

        const throneUrl = safeUrl(item.throne_url);
        const stores = [...item.stores.values()].join(", ");
        if (stores || !throneUrl) {
            const prefix = throneUrl ? "From" : "Available from";
            content.append(makeElement(
                "p",
                "support-gift-retailers",
                stores ? `${prefix} ${stores}` : "Purchase options available"
            ));
        }

        content.append(createGiftFooter(item, throneUrl));
        card.append(imageForItem(item), content);

        return card;
    }

    function prepareGift(item) {
        const stores = giftStores(item);
        const labels = forGift(item);
        const summary = item.description?.trim() || "";
        const description = /^a gift idea from aaron[’']s list\.?$/i.test(summary) ? "" : summary;
        const searchable = searchText([
            item.title,
            description,
            ...labels.map(labelSearchText),
            item.throne_url ? "Throne" : "",
            ...stores.values()
        ].join(" "));

        return { ...item, description, labels, labelKeys: new Set(labels.map(keyFor)), stores, searchable };
    }

    function renderLabelSelection() {
        const count = state.selectedLabels.size;
        ui.labelCount.textContent = count ? ` (${count})` : "";
        for (const checkbox of ui.labelOptions.querySelectorAll("input")) {
            checkbox.checked = state.selectedLabels.has(checkbox.value);
        }

        const chips = [...state.selectedLabels].map(key => {
            const name = state.labelNames.get(key);
            const chip = makeElement("button", "support-chip support-filter-chip", name);
            const remove = makeElement("span", "", "×");
            remove.setAttribute("aria-hidden", "true");
            chip.type = "button";
            chip.value = key;
            chip.setAttribute("aria-label", `Remove ${name} filter`);
            chip.append(remove);
            return chip;
        });

        ui.activeLabels.replaceChildren(...chips);
        ui.activeLabels.hidden = chips.length === 0;
    }

    function renderItems({ append = false } = {}) {
        const store = ui.store.value;
        const terms = searchText(ui.search.value).split(" ").filter(Boolean);
        const selectedLabels = [...state.selectedLabels];
        const items = state.items.filter(item =>
            (!store || item.stores.has(store)) &&
            selectedLabels.every(label => item.labelKeys.has(label)) &&
            terms.every(term => item.searchable.includes(term))
        );
        const total = state.items.length;
        const hasFilters = Boolean(store) || selectedLabels.length > 0 || ui.search.value.trim() !== "";
        const start = append ? itemsHost.childElementCount : 0;
        const cards = items.slice(start, state.visibleLimit).map(createGiftCard);
        if (append) itemsHost.append(...cards);
        else itemsHost.replaceChildren(...cards);

        const visible = itemsHost.childElementCount;
        const matches = `${items.length} ${hasFilters ? "matching " : ""}${items.length === 1 ? "gift" : "gifts"}`;
        ui.resultCount.textContent = visible < items.length ? `Showing ${visible} of ${matches}` : matches;
        ui.showMore.hidden = visible >= items.length;
        ui.clear.hidden = !hasFilters;
        renderLabelSelection();

        ui.empty.hidden = items.length > 0;
        if (!items.length) {
            ui.emptyTitle.textContent = total ? "No gifts match your filters" : "No gifts are available right now";
            ui.emptyCopy.textContent = total
                ? "Try a different search or clear your filters."
                : "Browse the full wishlists for more gift ideas.";
        }
    }

    function renderFilteredItems() {
        state.visibleLimit = GIFT_BATCH_SIZE;
        renderItems();
    }

    function filterLabelOptions() {
        const query = searchText(ui.labelSearch.value);
        let hasMatches = false;

        for (const option of ui.labelOptions.children) {
            option.hidden = !option.dataset.searchText.includes(query);
            if (!option.hidden) hasMatches = true;
        }
        ui.labelEmpty.hidden = hasMatches;
    }

    function populateLabels() {
        const names = new Map();
        for (const item of state.items) {
            for (const label of item.labels) {
                const key = keyFor(label);
                if (!names.has(key)) names.set(key, label);
            }
        }
        state.labelNames = names;

        for (const key of state.selectedLabels) {
            if (!names.has(key)) state.selectedLabels.delete(key);
        }

        const options = [...names].sort(([, first], [, second]) => first.localeCompare(second))
            .map(([key, name]) => {
                const checkbox = makeElement("input");
                checkbox.type = "checkbox";
                checkbox.value = key;
                checkbox.setAttribute("aria-controls", itemsHost.id);
                const label = makeElement("label");
                label.dataset.searchText = labelSearchText(name);
                label.append(checkbox, makeElement("span", "", name));
                return label;
            });

        ui.labelOptions.replaceChildren(...options);
        ui.labelFilters.hidden = options.length === 0;
        filterLabelOptions();
    }

    function populateStores() {
        const stores = new Map();

        for (const item of state.items) {
            for (const [key, label] of item.stores) {
                if (!stores.has(key)) stores.set(key, label);
            }
        }

        const selected = ui.store.value;
        const options = [...stores]
            .sort(([, first], [, second]) => first.localeCompare(second))
            .map(([key, label]) => new Option(label, key));

        ui.store.replaceChildren(new Option("All stores", ""), ...options);
        ui.store.value = stores.has(selected) ? selected : "";
        ui.storeFilter.hidden = options.length === 0;
    }

    async function loadItems() {
        const payload = await callRegistry();
        state.items = Array.isArray(payload.items) ? payload.items.map(prepareGift) : [];
        if (ui.retailerInstructions) {
            ui.retailerInstructions.hidden = state.items.every(item => item.throne_url);
        }
        populateLabels();
        populateStores();
        ui.controls.hidden = state.items.length === 0;
        clearStatus();
        renderItems();
    }

    function formatExpiry(value) {
        const date = new Date(value);

        if (Number.isNaN(date.getTime())) return "Reservation time unavailable";

        return `Reserved until ${new Intl.DateTimeFormat("en-US", {
            dateStyle: "medium",
            timeStyle: "short"
        }).format(date)}`;
    }

    function retailerLink(link, className = "support-button support-button-primary") {
        const url = safeUrl(link.url);

        if (!url) return null;

        const price = Number.isInteger(link.price_cents)
            ? ` — ${formatPrice(link.price_cents, link.currency || "USD")}`
            : "";
        const anchor = makeElement(
            "a",
            className,
            `Shop at ${link.retailer || "retailer"}${price}`
        );
        anchor.href = url;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";

        return anchor;
    }

    function openClaimDialog(claim) {
        state.activeClaim = claim;
        ui.dialogTitle.textContent = claim.title || "Gift Reserved";
        ui.dialogCopy.textContent = formatExpiry(claim.expires_at);
        ui.dialogLinks.replaceChildren(
            ...(claim.links || []).map(link => retailerLink(link)).filter(Boolean)
        );

        if (typeof ui.dialog.showModal === "function") {
            if (!ui.dialog.open) ui.dialog.showModal();
        } else {
            ui.dialog.setAttribute("open", "");
        }
    }

    function createClaimCard(claim) {
        const card = makeElement("article", "support-claim-card");
        const copy = makeElement("div");
        const title = makeElement("h3", "", claim.title || "Reserved gift");
        const expiry = makeElement("p", "", formatExpiry(claim.expires_at));
        const actions = makeElement("div", "support-claim-actions");
        const manage = makeElement(
            "button",
            "support-button support-button-primary",
            "Manage Reservation"
        );
        const release = makeElement(
            "button",
            "support-button support-button-secondary",
            "Release"
        );

        manage.type = "button";
        release.type = "button";
        manage.addEventListener("click", () => openClaimDialog(claim));
        release.addEventListener("click", () => updateClaim(claim, "released", release));
        copy.append(title, expiry);
        actions.append(manage, release);
        card.append(copy, actions);

        return card;
    }

    function renderClaims() {
        const active = state.claims.filter(claim => claim.status === "reserved");

        ui.claimsSection.hidden = active.length === 0;
        ui.claims.replaceChildren(...active.map(createClaimCard));
    }

    async function loadClaims() {
        const tokens = readStoredTokens();

        if (!tokens.length) {
            state.claims = [];
            renderClaims();
            return;
        }

        try {
            const payload = await callRegistry({ action: "claims", tokens });
            const claims = Array.isArray(payload.claims) ? payload.claims : [];
            const activeClaims = claims.filter(claim => claim.status === "reserved");

            state.claims = activeClaims;
            writeStoredTokens(activeClaims.map(claim => claim.token));
            renderClaims();
        } catch (error) {
            console.error("Could not restore gift reservations.", error);
        }
    }

    async function reserveItem(item, button) {
        button.disabled = true;
        button.textContent = "Reserving…";

        try {
            const payload = await callRegistry({ action: "reserve", itemId: item.id });
            const claim = payload.claim;

            if (!claim?.token || !UUID_PATTERN.test(claim.token)) {
                throw new Error("The registry returned an invalid reservation.");
            }

            rememberToken(claim.token);
            openClaimDialog(claim);
            showToast("Gift reserved. Choose a retailer, then return here to confirm it.");
            await Promise.all([loadItems(), loadClaims()]);
        } catch (error) {
            if (error.code === "ITEM_UNAVAILABLE") {
                showToast("Someone else reserved that gift just before you. The list has been refreshed.");
                await loadItems().catch(() => {});
            } else if (["RATE_LIMITED", "TOO_MANY_ACTIVE"].includes(error.code)) {
                showToast("Several reservations were recently made from this connection. Please wait before trying another.");
            } else {
                showToast(error.message || "That gift could not be reserved.");
            }
        } finally {
            button.disabled = false;
            button.textContent = "Reserve Gift";
        }
    }

    async function updateClaim(claim, action, button) {
        button.disabled = true;

        try {
            await callRegistry({ action: "update", token: claim.token, status: action });
            forgetToken(claim.token);
            state.activeClaim = null;

            if (ui.dialog.open) ui.dialog.close();

            showToast(
                action === "purchased"
                    ? "Thank you! The gift has been marked as purchased."
                    : "The reservation has been released."
            );
            await Promise.all([loadItems(), loadClaims()]);
        } catch (error) {
            if (error.code === "CLAIM_EXPIRED") {
                forgetToken(claim.token);
                showToast("That reservation expired and the gift is available again.");
                await Promise.all([loadItems(), loadClaims()]);
            } else {
                showToast(error.message || "The reservation could not be updated.");
            }
        } finally {
            button.disabled = false;
        }
    }

    function bindEvents() {
        ui.search.addEventListener("input", renderFilteredItems);
        ui.store.addEventListener("change", renderFilteredItems);
        ui.labelSearch.addEventListener("input", filterLabelOptions);
        ui.labelFilters.addEventListener("keydown", event => {
            if (event.key === "Escape" && ui.labelFilters.open) {
                event.preventDefault();
                ui.labelFilters.open = false;
                ui.labelToggle.focus();
            }
        });
        document.addEventListener("click", event => {
            if (ui.labelFilters.open && !ui.labelFilters.contains(event.target)) {
                ui.labelFilters.open = false;
            }
        });
        ui.labelOptions.addEventListener("change", event => {
            const checkbox = event.target;
            if (checkbox.checked) state.selectedLabels.add(checkbox.value);
            else state.selectedLabels.delete(checkbox.value);
            renderFilteredItems();
        });
        ui.activeLabels.addEventListener("click", event => {
            const button = event.target.closest("button");
            if (!button) return;

            const index = [...ui.activeLabels.children].indexOf(button);
            state.selectedLabels.delete(button.value);
            renderFilteredItems();
            const next = ui.activeLabels.children[index] || ui.activeLabels.lastElementChild || ui.labelToggle;
            next.focus();
        });
        ui.clear.addEventListener("click", () => {
            ui.search.value = "";
            ui.store.value = "";
            ui.labelSearch.value = "";
            state.selectedLabels.clear();
            filterLabelOptions();
            ui.search.focus();
            renderFilteredItems();
        });
        ui.showMore.addEventListener("click", () => {
            const previousCount = itemsHost.childElementCount;
            state.visibleLimit += GIFT_BATCH_SIZE;
            renderItems({ append: true });
            const nextTitle = itemsHost.children[previousCount]?.querySelector("h3");
            if (nextTitle) {
                nextTitle.tabIndex = -1;
                nextTitle.focus();
            }
        });
        ui.copySite.addEventListener("click", copySiteLink);
        ui.copySite.hidden = false;
        ui.confirm.addEventListener("click", () => {
            if (state.activeClaim) {
                updateClaim(state.activeClaim, "purchased", ui.confirm);
            }
        });
        ui.release.addEventListener("click", () => {
            if (state.activeClaim) {
                updateClaim(state.activeClaim, "released", ui.release);
            }
        });
        ui.dialog.addEventListener("close", () => {
            state.activeClaim = null;
        });
    }

    function updateSeasonalNote() {
        const note = document.querySelector("[data-seasonal-note]");

        if (!note) return;

        const end = new Date(`${note.dataset.seasonalEnd}T00:00:00`);

        if (!Number.isNaN(end.getTime()) && new Date() >= end) {
            note.hidden = true;
        }
    }

    function bindPaymentButtons() {
        for (const button of document.querySelectorAll("[data-copy-payment]")) {
            const handle = button.closest("article").querySelector(".bold-text");
            if (!handle || !navigator.clipboard?.writeText) continue;
            const label = button.textContent;
            let timer;
            button.hidden = false;
            button.setAttribute("aria-live", "polite");
            button.addEventListener("click", async () => {
                clearTimeout(timer);
                try {
                    await navigator.clipboard.writeText(handle.textContent);
                    button.textContent = "Payment ID copied";
                } catch {
                    button.textContent = "Select and copy the ID above";
                }
                timer = setTimeout(() => { button.textContent = label; }, 3000);
            });
        }
    }

    async function init() {
        bindPaymentButtons();
        bindEvents();
        updateSeasonalNote();

        try {
            const response = await fetch("/data/config.json", { cache: "no-store" });

            if (!response.ok) throw new Error("Site configuration could not be loaded.");

            const config = await response.json();
            state.apiUrl = safeUrl(config?.supportRegistry?.apiUrl, { allowLocal: true }) || "";

            if (!state.apiUrl) {
                setStatus(
                    "The gift list is being set up. You can browse the full wishlists above.",
                    "setup"
                );
                return;
            }

            await Promise.all([loadItems(), loadClaims()]);
        } catch (error) {
            console.error("Support registry failed to load.", error);
            setStatus(
                "The gift list is temporarily unavailable. You can browse the full wishlists above.",
                "error"
            );
        }
    }

    init();
})();
