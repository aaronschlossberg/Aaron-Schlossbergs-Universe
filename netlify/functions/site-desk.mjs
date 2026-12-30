import { gifts, tips } from "../site-desk/support.mjs";
import { journalPath, validateJournal } from "../../authoring/journal.mjs";
import { createHash } from "node:crypto";
const journalRevision = text => createHash("sha256").update(text).digest("hex");
import { getStore } from "@netlify/blobs";
import {
    configuration, DeskError, finishSignIn, isConfigured, requireAdmin,
    requireSameOrigin, signOut, startSignIn
} from "../site-desk/auth.mjs";
import {
    catalog, navigation, navigationChanges, normalizeForm, orderingChanges, publication,
    readPage, requireRoute, snapshot, unpublish, validateAddress
} from "../site-desk/content.mjs";
import { github } from "../site-desk/github.mjs";
import { readDeskImage, serveDeskImage, uploadDeskImage } from "../site-desk/media.mjs";

export const config = { path: ["/admin/api", "/admin/sign-in", "/admin/auth/callback", "/admin/sign-out"] };

const keyFor = route => "pages/" + Buffer.from(route).toString("base64url");
const messageHeaders = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer"
};
const json = (data, status = 200) => Response.json(data, { status, headers: messageHeaders });

function requireRevision(actual, expected, message) {
    if (actual !== expected) throw new DeskError(message, 409);
}

function pageState(current, stored) {
    const draft = stored?.data?.state === "draft" ? stored.data : null;
    return {
        data: draft?.value ?? current?.data ?? null,
        revision: current?.revision ?? null,
        draftBase: draft?.base ?? null,
        draftRevision: draft ? stored.etag : null,
        published: current?.published ?? false,
        canUnpublish: current?.canUnpublish ?? false,
        exists: Boolean(current)
    };
}

async function saveDraft(store, route, stored, value, revision) {
    const state = { state: "draft", value, base: revision };
    const result = await store.setJSON(keyFor(route), state, {
        ...(stored ? { onlyIfMatch: stored.etag } : { onlyIfNew: true }),
        metadata: { state: "draft", route, title: value.title, type: value.type }
    });
    if (!result.modified) throw new DeskError("This draft changed in another tab. Reopen it before saving again.", 409);
    return { data: state, etag: result.etag };
}

async function closeDraft(store, route, stored) {
    return (await store.setJSON(keyFor(route), { state: "closed" }, {
        onlyIfMatch: stored.etag,
        metadata: { state: "closed" }
    })).modified;
}

async function commit(git, site, description, changes) {
    const result = changes.size ? await git.commit(site.oid, "Site Desk: " + description, changes) : null;
    return { commit: result, changed: Boolean(result) };
}

async function readApi(url, git, store, request, settings) {
    const view = url.searchParams.get("view");
    if (view === "gifts") return json(await gifts(request, settings));
    if (view === "tips") return json(await tips(git));
    const site = await snapshot(git);
    if (view === "journal") {
        const source = await site.read(journalPath);
        return json({ rows: JSON.parse(source), revision: journalRevision(source) });
    }
    if (view === "catalog") {
        const { blobs } = await store.list({ prefix: "pages/" });
        const drafts = [];
        for (let offset = 0; offset < blobs.length; offset += 12) {
            const entries = await Promise.all(blobs.slice(offset, offset + 12).map(blob => store.getMetadata(blob.key)));
            drafts.push(...entries.map(item => item?.metadata).filter(item => item?.state === "draft"));
        }
        return json({ ...catalog(site), drafts });
    }
    if (view === "page") {
        const route = requireRoute(url.searchParams.get("route"));
        const [current, stored] = await Promise.all([
            readPage(site, route),
            store.getWithMetadata(keyFor(route), { type: "json" })
        ]);
        return json(pageState(current, stored));
    }
    if (view === "navigation") {
        const { links, revision } = await navigation(site);
        return json({ links, revision });
    }
    throw new DeskError("This Site Desk view does not exist.", 404);
}

async function writeApi(request, git, store, settings) {
    if (!(request.headers.get("content-type") || "").startsWith("application/json")) {
        throw new DeskError("Site Desk accepts JSON requests.", 415);
    }
    const body = await request.text();
    if (Buffer.byteLength(body) > 1_000_000) throw new DeskError("The request exceeds the page size limit.", 413);
    let input;
    try {
        input = JSON.parse(body);
        if (!input || typeof input.action !== "string") throw new Error();
    } catch {
        throw new DeskError("This Site Desk request is invalid.");
    }

    if (input.action === "gifts") return json(await gifts(request, settings, input));
    if (input.action === "tips") return json(await tips(git, input));
    const site = await snapshot(git);
    if (input.action === "journal") {
        const source = await site.read(journalPath);
        requireRevision(journalRevision(source), input.revision, "Updates changed elsewhere. Reopen Site Updates.");
        const rows = JSON.parse(source);
        const index = rows.findIndex(row => row.id === input.original);
        if (input.original && index < 0) throw new DeskError("Unknown update.");
        if (input.remove && index >= 0) rows.splice(index, 1);
        else if (index >= 0) rows[index] = input.row;
        else rows.unshift(input.row);
        try { validateJournal(rows); } catch (error) { throw new DeskError(error.message); }
        const next = JSON.stringify(rows, null, 2) + "\n";
        if (Buffer.byteLength(next) > 950000) throw new DeskError("The archive needs splitting before saving.");
        const changes = new Map();
        if (next !== source) changes.set(journalPath, next);
        const result = await commit(git, site, "Update site journal", changes);
        return json({ ...result, rows, revision: journalRevision(next) });
    }
    if (input.action === "navigation") {
        const current = await navigation(site);
        requireRevision(current.revision, input.revision, "The menu changed. Reopen it before publishing.");
        return json(await commit(git, site, "Update primary navigation", navigationChanges(site, current, input.links)));
    }
    if (input.action === "order") {
        requireRevision(catalog(site).orderRevision, input.revision, "The collections changed. Reopen ordering before publishing.");
        const changes = orderingChanges(site, input.collection, input.routes);
        return json(await commit(git, site, "Reorder " + (input.collection === "info" ? "Info Sprawlings" : "Writings"), changes));
    }
    if (!["save", "discard", "publish", "unpublish"].includes(input.action)) {
        throw new DeskError("This Site Desk action does not exist.", 404);
    }

    const route = requireRoute(input.route);
    const [current, stored] = await Promise.all([
        readPage(site, route),
        store.getWithMetadata(keyFor(route), { type: "json" })
    ]);
    const state = pageState(current, stored);
    if (input.action === "unpublish") {
        requireRevision(state.revision, input.revision, "This page changed. Reopen it before unpublishing.");
        return json(await commit(git, site, "Unpublish " + route, unpublish(site, current)));
    }

    requireRevision(state.draftRevision, input.draftRevision,
        "The saved draft changed in another tab. Reopen the draft before continuing.");
    if (input.action === "discard") {
        if (!state.draftRevision) throw new DeskError("There is no saved draft.", 404);
        if (!await closeDraft(store, route, stored)) throw new DeskError("The draft changed. Reopen it before discarding.", 409);
        return json(pageState(current, null));
    }
    if (input.action === "save") {
        const base = state.draftRevision ? state.draftBase : state.revision;
        requireRevision(base, input.revision, "The source changed. Reopen the page before saving.");
        const value = normalizeForm(input.value, current);
        if (!current && !state.draftRevision) await validateAddress(site, route, value.type);
        const saved = await saveDraft(store, route, stored, value, base);
        return json(pageState(current, saved));
    }

    if (!state.draftRevision) throw new DeskError("Save the draft before publishing.", 404);
    requireRevision(state.revision, state.draftBase, "The source changed after this draft was opened. Copy your edits, reopen the current page, and apply them there.");
    const changes = await publication(
        site, route, current, normalizeForm(state.data, current), file => readDeskImage(store, file)
    );
    const result = await commit(git, site, "Publish " + route, changes);
    // Publication succeeded even if another tab edited the draft while GitHub was committing.
    let draftClosed = false;
    try {
        draftClosed = await closeDraft(store, route, stored);
    } catch (error) {
        console.error("Site Desk could not retire the saved draft after a GitHub commit.", error.name);
    }
    return json({ ...result, draftClosed });
}

export function makeHandler({
    env = process.env,
    makeGit = github,
    makeStore = () => getStore({ name: "asu-site-desk-drafts", consistency: "strong" })
} = {}) {
    const settings = configuration(env);
    return async request => {
        try {
            const url = new URL(request.url);
            if (url.origin !== settings.origin || !isConfigured(settings)) {
                return json({ error: "Site Desk needs its production sign-in and publishing configuration." }, 503);
            }
            if (url.pathname === "/admin/sign-in" && request.method === "POST") return startSignIn(request, settings);
            if (url.pathname === "/admin/auth/callback" && request.method === "GET") return await finishSignIn(request, settings);
            if (url.pathname === "/admin/sign-out" && request.method === "POST") return signOut(request, settings);
            if (url.pathname !== "/admin/api") return json({ error: "Site Desk route not found." }, 404);
            if (!["GET", "POST"].includes(request.method)) return json({ error: "Method not allowed." }, 405);
            if (request.method === "POST") requireSameOrigin(request, settings);
            const admin = await requireAdmin(request, settings);
            const view = url.searchParams.get("view");
            if (request.method === "GET" && view === "session") return json(admin);
            const store = makeStore();
            if (view === "media") {
                return request.method === "GET"
                    ? await serveDeskImage(store, url.searchParams.get("file") || "", messageHeaders)
                    : json(await uploadDeskImage(request, store), 201);
            }
            const git = makeGit(settings);
            return request.method === "GET"
                ? await readApi(url, git, store, request, settings)
                : await writeApi(request, git, store, settings);
        } catch (error) {
            if (error instanceof DeskError) return json({ error: error.message }, error.status);
            console.error("Site Desk request failed:", error.name);
            return json({ error: "Site Desk could not finish the request. Reopen it before retrying a publish." }, 502);
        }
    };
}

export default makeHandler();
