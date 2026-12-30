import { createHash, randomUUID } from "node:crypto";
import { DeskError, sessionToken } from "./auth.mjs";
import { normalizeSlashSpacing } from "../../scripts/site-typography.mjs";
import { escapeHtml as esc, jsonText } from "../../scripts/site-desk-layout.mjs";

const tipFile = "authoring/support-tips.json";
const pageFile = "support/index.html";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const revision = source => createHash("sha256").update(source).digest("hex");

function field(value, limit, required = false) {
    if (typeof value !== "string" || value.trim().length > limit || (required && !value.trim())) {
        throw new DeskError("Check the required fields and text lengths.");
    }
    return normalizeSlashSpacing(value.trim());
}

function integer(value, min = -2147483648, max = 2147483647) {
    if (!Number.isInteger(value) || value < min || value > max) throw new DeskError("Check the numeric fields.");
    return value;
}

function visibility(row) {
    if (typeof row.active !== "boolean") throw new DeskError("Choose whether to show this entry.");
    return row.active;
}

function address(value, image = false) {
    if (value === "") return "";
    if (typeof value === "string" && value.length <= 2048 && !/[\s\\\u0000-\u001f]/u.test(value)) {
        if (image && /^\/(?!\/)/.test(value)) return value;
        if (/^https:\/\/[^/]/i.test(value) && URL.canParse(value)) {
            const url = new URL(value);
            if (!url.username && !url.password) return url.href;
        }
    }
    throw new DeskError(image ? "Use an HTTPS image URL or a site path starting with /." : "Enter a complete HTTPS address.");
}

function labels(values) {
    if (!Array.isArray(values) || values.length > 100) throw new DeskError("Check the list of labels or stores.");
    return [...new Set(values.map(value => field(value, 80, true)))];
}

function giftRow(row, adding) {
    const link = address(row.throne_url);
    let throne = null;
    if (link) {
        const url = new URL(link);
        const parts = url.pathname.replace(/\/$/, "").split("/");
        if (!["throne.com", "www.throne.com"].includes(url.host) || parts.length !== 4 ||
            !/^[a-z0-9_.-]+$/i.test(parts[1]) || parts[2] !== "item" || !uuid.test(parts[3])) {
            throw new DeskError("Paste the individual Throne gift link ending in /item/ and its ID.");
        }
        throne = "https://throne.com/" + parts.slice(1).join("/");
    } else if (adding) throw new DeskError("Add a Throne item URL.");
    return {
        title: field(row.title, 180, true), description: field(row.description, 1000),
        image_url: address(row.image_url, true) || null, throne_url: throne,
        labels: row.labels === null ? null : labels(row.labels), source_stores: labels(row.source_stores),
        priority: integer(row.priority, 1, 3), quantity_wanted: integer(row.quantity_wanted, 1, 99),
        sort_order: integer(row.sort_order), active: visibility(row)
    };
}

export async function gifts(request, settings, input = null) {
    const op = input === null ? "list" : input.op;
    const payload = { op };
    if (input) {
        if (!["add", "edit", "restore", "deactivate", "trash", "purge"].includes(op)) throw new DeskError("Unknown gift action.");
        if (op !== "add") {
            if (!uuid.test(input.id) || typeof input.revision !== "string" || !Number.isFinite(Date.parse(input.revision))) {
                throw new DeskError("Reopen this gift first.");
            }
            payload.id = input.id;
            payload.revision = input.revision;
        }
        if (op === "add" || op === "edit") payload.row = giftRow(input.row || {}, op === "add");
    }
    const response = await fetch(settings.supabase + "/rest/v1/rpc/site_desk_gifts", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { apikey: settings.key, authorization: "Bearer " + sessionToken(request), "content-type": "application/json" },
        body: JSON.stringify({ payload })
    }).catch(() => { throw new DeskError("Gift service unavailable. Reload gifts before retrying.", 502); });
    const data = await response.json().catch(() => null);
    if (response.ok && Array.isArray(data?.rows)) return data;
    if (response.status === 401) throw new DeskError("Sign into Site Desk again.", 401);
    if (response.status === 404 || data?.code === "42501") {
        throw new DeskError("Check the Site Desk Google account and run supabase/site-desk-gifts.sql once in the registry project.", 503);
    }
    if (data?.code === "23503") throw new DeskError("This gift has claim history. Keep it in Trash to preserve those records.", 409);
    if (data?.code === "23505" || data?.message === "DUPLICATE_GIFT") {
        throw new DeskError("That Throne link already exists. Search all gifts, including Trash, and edit or restore it.", 409);
    }
    if (data?.message === "STALE_GIFT") throw new DeskError("This gift changed elsewhere. Copy your edits and reload gifts.", 409);
    throw new DeskError("Could not confirm the gift change. Reload and check the item before trying again.", 502);
}

function tipRow(row, id) {
    const url = address(row.url);
    const handle = field(row.handle, 180);
    if (!url && !handle) throw new DeskError("Provide a payment link or a public payment ID.");
    return {
        id, title: field(row.title, 80, true), description: field(row.description, 400),
        handle, url, button: field(row.button, 90), image_url: address(row.image_url, true),
        sort_order: integer(row.sort_order), active: visibility(row)
    };
}

function card(row) {
    const brand = ["venmo", "paypal"].find(name => row.image_url === "/assets/img/support/" + name + ".svg");
    const icon = row.image_url
        ? `<img src="${esc(row.image_url)}" alt="" width="48" height="48" referrerpolicy="no-referrer">`
        : esc(Array.from(row.title)[0].toUpperCase());
    const handle = row.handle ? ` <span class="bold-text">${esc(row.handle)}</span>` : "";
    const button = row.url
        ? `<a class="support-button support-button-primary" href="${esc(row.url)}" target="_blank" rel="noopener noreferrer">${esc(row.button || "Tip with " + row.title)}</a>`
        : `<button type="button" class="support-button support-button-primary" data-copy-payment hidden>${esc(row.button || "Copy payment ID")}</button>`;
    return `                <article class="support-option-card${brand ? " support-option-card-" + brand : ""}">
                    <span class="support-option-mark" aria-hidden="true">${icon}</span>
                    <div>
                        <h3>${esc(row.title)}</h3>
                        <p>${esc(row.description)}${handle}</p>
                    </div>
                    ${button}
                </article>`;
}

export function renderTips(page, rows) {
    const active = rows.filter(row => row.active);
    const start = '        <section class="support-section" id="leave-a-tip"';
    const end = "            <!-- End of tip cards -->";
    const from = page.indexOf(start);
    const to = page.indexOf(end, from);
    if (from < 0 || to < 0 || to > page.indexOf("</section>", from) || page.indexOf(start, from + 1) >= 0) throw new DeskError("Check the Leave a Tip section in the page source.");
    const body = active.length
        ? `If you’d like to leave a tip, choose whichever option works best for you.`
        : "I’m not accepting tips at the moment. Sharing my work is always welcome.";
    const grid = active.length ? `

            <div class="support-option-grid centered-card-row">
${active.map(card).join("\n\n")}
            </div>` : "";
    return page.slice(0, from) + start + ` aria-labelledby="tip-heading">
            <div class="support-section-heading">
                <h2 id="tip-heading">Leave a Tip</h2>
                <p>${body}</p>
            </div>${grid}
` + page.slice(to);
}

export async function tips(git, input = null) {
    const oid = await git.head();
    const [source, page] = await Promise.all([git.read(tipFile, oid), git.read(pageFile, oid)]);
    const version = revision(source + page);
    const rows = JSON.parse(source).map(row => tipRow(row, row.id));
    if (!input) return { rows, revision: version };
    if (input.revision !== version) throw new DeskError("The Support page changed elsewhere. Copy your edits and reload cards.", 409);
    const index = rows.findIndex(row => row.id === input.id);
    if (input.op !== "add" && index < 0) throw new DeskError("Reopen the card before editing it.");
    let selected = input.id;
    switch (input.op) {
        case "add":
            selected = randomUUID();
            rows.push(tipRow(input.row || {}, selected));
            break;
        case "edit": rows[index] = tipRow(input.row || {}, selected); break;
        case "deactivate": rows[index].active = false; break;
        case "restore": rows[index].active = true; break;
        case "delete": rows.splice(index, 1); selected = null; break;
        default: throw new DeskError("Unknown tip card action.");
    }
    rows.sort((a, b) => a.sort_order - b.sort_order);
    const next = jsonText(rows);
    const html = renderTips(page, rows);
    const changes = new Map();
    if (next !== source) changes.set(tipFile, next);
    if (html !== page) changes.set(pageFile, html);
    const commit = changes.size ? await git.commit(oid, "Site Desk: Update Leave a Tip cards", changes) : null;
    return { rows, selected, revision: revision(next + html), commit };
}
