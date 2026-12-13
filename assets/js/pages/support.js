(() => {
    const itemsHost = document.querySelector("[data-support-items]");

    if (!itemsHost) return;

    const STORAGE_KEY = "asu-support-claims-v1";
    const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    // Themes can match the description. Gift types use the title and category.
    const GIFT_TOPICS = [
        {
            label: "Pokémon",
            pattern: /\b(?:pokemon|pikachu|eevee|pokedex|poke ?balls?)\b/,
            includeDescription: true
        },
        {
            label: "Harry Potter",
            pattern: /\b(?:harry potter|hogwarts|wizarding world|fantastic beasts|gryffindor|hufflepuff|ravenclaw|slytherin)\b/,
            includeDescription: true
        },
        { label: "LEGO", pattern: /\blegos?\b/, includeDescription: true },
        {
            label: "Books",
            pattern: /\b(?:e?books?|hardcovers?|paperbacks?|novels?|manga)\b/,
            exclude: /\b(?:book nooks?|book ?ends?|bookmarks?|book stands?|book sleeves?)\b/
        },
        {
            label: "Switch Games",
            pattern: /\b(?:nintendo switch|switch(?: 2)? (?:edition|(?:video )?games?))\b/,
            exclude: /\b(?:accessor(?:y|ies)|amiibo|consoles?|controllers?|joy cons?|chargers?|docks?|(?:carrying|storage|switch(?: 2)?) cases?|case only|screen protectors?|guides?|manuals?|books?)\b/
        },
        { label: "Board Games", pattern: /\b(?:board|tabletop) games?\b/ }
    ];
    const DEFAULT_TOPIC_LABELS = new Map(GIFT_TOPICS.map(({ label }) => [foldText(label), label]));
    const TOPIC_ALIASES = new Map([
        ["legos", "lego"],
        ["lego set", "lego"],
        ["lego sets", "lego"],
        ["book", "books"],
        ["switch game", "switch games"],
        ["board game", "board games"]
    ]);
    const ui = {
        status: document.querySelector("[data-support-status]"),
        empty: document.querySelector("[data-support-empty]"),
        emptyTitle: document.querySelector("[data-support-empty-title]"),
        emptyCopy: document.querySelector("[data-support-empty-copy]"),
        controls: document.querySelector("[data-support-controls]"),
        retailerInstructions: document.querySelector("[data-support-retailer-instructions]"),
        search: document.querySelector("[data-support-search]"),
        topicFilters: document.querySelector("[data-support-topic-filters]"),
        topics: document.querySelector("[data-support-topics]"),
        storeFilter: document.querySelector("[data-support-store-filter]"),
        store: document.querySelector("[data-support-store]"),
        resultCount: document.querySelector("[data-support-result-count]"),
        clear: document.querySelector("[data-support-clear]"),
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
        selectedTopics: new Set()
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
        return "Nice to have";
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
        const meta = makeElement("div", "support-gift-meta");
        const priority = makeElement(
            "span",
            "support-chip support-chip-priority",
            priorityLabel(Number(item.priority))
        );
        const category = makeElement("span", "support-chip", item.category || "Other");
        const title = makeElement("h3", "", item.title);
        const description = makeElement(
            "p",
            "support-gift-description",
            item.description || "A gift idea from Aaron’s list."
        );
        const throneUrl = safeUrl(item.throne_url);

        meta.append(priority, category);
        content.append(meta, title, description);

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

    function foldText(value) {
        return String(value ?? "")
            .toLowerCase()
            .normalize("NFD")
            .replace(/\p{M}/gu, "");
    }

    function normalizeSearch(value) {
        return foldText(value)
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .replace(/\blegos\b/g, "lego")
            .trim();
    }

    function prepareGift(item) {
        const stores = giftStores(item);
        const titleAndCategory = normalizeSearch([item.title, item.category || "Other"].join(" "));
        const description = normalizeSearch(item.description);
        const summary = `${titleAndCategory} ${description}`;
        const manualTags = (Array.isArray(item.tags) ? item.tags : [])
            .filter(tag => typeof tag === "string")
            .map(tag => tag.trim().replace(/\s+/g, " "))
            .filter(Boolean);
        const topicLabels = manualTags.length
            ? manualTags
            : GIFT_TOPICS.filter(({ pattern, includeDescription, exclude }) => (
                pattern.test(includeDescription ? summary : titleAndCategory)
                && !exclude?.test(titleAndCategory)
            )).map(({ label }) => label);
        const topics = new Map();

        for (const label of topicLabels) {
            const normalized = foldText(label);
            const key = TOPIC_ALIASES.get(normalized) ?? normalized;
            if (!topics.has(key)) topics.set(key, DEFAULT_TOPIC_LABELS.get(key) ?? label);
        }

        const searchText = normalizeSearch([
            summary,
            ...topics.values(),
            item.throne_url ? "Throne" : "",
            ...stores.values()
        ].join(" "));

        return { ...item, topics, stores, searchText };
    }

    function renderItems() {
        const store = ui.store.value;
        const terms = normalizeSearch(ui.search.value).split(" ").filter(Boolean);
        const selectedTopics = [...state.selectedTopics];
        const items = state.items.filter(item =>
            selectedTopics.every(topic => item.topics.has(topic)) &&
            terms.every(term => item.searchText.includes(term))
        ).filter(item => !store || item.stores.has(store));
        const total = state.items.length;
        const hasFilters = Boolean(store) || selectedTopics.length > 0 || ui.search.value.trim() !== "";
        const totalLabel = `${total} ${total === 1 ? "gift" : "gifts"}`;

        for (const button of ui.topics.querySelectorAll("button")) {
            button.setAttribute("aria-pressed", state.selectedTopics.has(button.dataset.supportTopic));
        }
        ui.clear.hidden = !hasFilters;
        ui.resultCount.textContent = hasFilters ? `Showing ${items.length} of ${totalLabel}` : totalLabel;

        itemsHost.replaceChildren(...items.map(createGiftCard));
        ui.empty.hidden = items.length > 0;
        if (!items.length) {
            ui.emptyTitle.textContent = total ? "No gifts match your filters" : "No gifts are available right now";
            ui.emptyCopy.textContent = total
                ? "Try a different search or clear your filters."
                : "Browse the full wishlists below for more gift ideas.";
        }
    }

    function populateTopics() {
        const availableTopics = new Map();

        for (const item of state.items) {
            for (const [key, label] of item.topics) {
                if (!availableTopics.has(key)) availableTopics.set(key, label);
            }
        }

        for (const topic of state.selectedTopics) {
            if (!availableTopics.has(topic)) state.selectedTopics.delete(topic);
        }

        const customTopics = [...availableTopics.keys()]
            .filter(key => !DEFAULT_TOPIC_LABELS.has(key))
            .sort((first, second) => availableTopics.get(first).localeCompare(availableTopics.get(second)));
        const topicKeys = [...DEFAULT_TOPIC_LABELS.keys(), ...customTopics]
            .filter(key => availableTopics.has(key));
        const buttons = topicKeys.map(key => {
            const button = makeElement("button", "", availableTopics.get(key));
            button.type = "button";
            button.dataset.supportTopic = key;
            button.setAttribute("aria-controls", itemsHost.id);
            return button;
        });

        ui.topicFilters.hidden = buttons.length === 0;
        ui.topics.replaceChildren(...buttons);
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
        populateTopics();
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
        ui.search.addEventListener("input", renderItems);
        ui.store.addEventListener("change", renderItems);
        ui.topics.addEventListener("click", event => {
            const button = event.target.closest("button[data-support-topic]");
            if (!button) return;

            const topic = button.dataset.supportTopic;
            if (state.selectedTopics.has(topic)) {
                state.selectedTopics.delete(topic);
            } else {
                state.selectedTopics.add(topic);
            }
            renderItems();
        });
        ui.clear.addEventListener("click", () => {
            ui.search.value = "";
            ui.store.value = "";
            state.selectedTopics.clear();
            ui.search.focus();
            renderItems();
        });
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

    async function init() {
        bindEvents();
        updateSeasonalNote();

        try {
            const response = await fetch("/data/config.json", { cache: "no-store" });

            if (!response.ok) throw new Error("Site configuration could not be loaded.");

            const config = await response.json();
            state.apiUrl = safeUrl(config?.supportRegistry?.apiUrl, { allowLocal: true }) || "";

            if (!state.apiUrl) {
                setStatus(
                    "The gift list is being set up. You can browse the full wishlists below.",
                    "setup"
                );
                return;
            }

            await Promise.all([loadItems(), loadClaims()]);
        } catch (error) {
            console.error("Support registry failed to load.", error);
            setStatus(
                "The gift list is temporarily unavailable. You can browse the full wishlists below.",
                "error"
            );
        }
    }

    init();
})();
