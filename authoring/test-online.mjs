import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { load } from "cheerio";
import { makeHandler } from "../netlify/functions/site-desk.mjs";
import { prepareSiteDeskOutput } from "../scripts/site-desk-build.mjs";
import {
    INFO_DIRECTORY, NAVIGATION_FILE, PAGES_FILE, WRITINGS_FILE, localRoute, readNavigation
} from "../scripts/site-desk-layout.mjs";

const ORIGIN = "https://www.aaronschlossberg.com";
const email = "editor@example.test";
const env = {
    SITE_DESK_SUPABASE_URL: "https://auth.example.test",
    SITE_DESK_SUPABASE_KEY: "public-test-key",
    SITE_DESK_ADMIN_EMAIL: email,
    SITE_DESK_GITHUB_TOKEN: "test-token"
};

function fixtures() {
    const files = new Map();
    const blobs = new Map();
    const images = new Map();
    let head = 0;
    let writing = 0;
    let changes = null;
    const read = async (file, _, options) => {
        if (files.has(file)) return files.get(file);
        try { return await readFile(new URL("../" + file, import.meta.url), "utf8"); }
        catch (error) {
            if (error.code === "ENOENT" && options?.optional) return null;
            throw error;
        }
    };
    const git = {
        read,
        head: async () => String(head),
        list: async directory => {
            const existing = await readdir(new URL("../" + directory, import.meta.url));
            const added = [...files.keys()].filter(file => file.startsWith(directory + "/"));
            return [...new Set([...existing.map(file => directory + "/" + file), ...added])];
        },
        exists: async file => files.has(file) || Boolean(await stat(new URL("../" + file, import.meta.url)).catch(() => null)),
        commit: async (expected, message, updates) => {
            assert.equal(expected, String(head));
            for (const [file, value] of updates) files.set(file, value);
            head++;
            changes = { message, updates };
            return { oid: String(head), url: "https://github.com/example/commit/" + head };
        }
    };
    const store = {
        get: async key => images.get(key) ?? null,
        set: async (key, bytes) => {
            if (images.has(key)) return { modified: false };
            images.set(key, bytes);
            return { modified: true };
        },
        list: async () => ({ blobs: [...blobs].map(([key, value]) => ({ key, etag: value.etag })) }),
        getMetadata: async key => blobs.get(key) ? { metadata: blobs.get(key).metadata } : null,
        getWithMetadata: async key => blobs.get(key) ?? null,
        setJSON: async (key, value, options) => {
            const before = blobs.get(key);
            if (options.onlyIfNew ? before : before?.etag !== options.onlyIfMatch) return { modified: false };
            const etag = "draft-" + (++writing);
            blobs.set(key, { etag, data: value, metadata: options.metadata });
            return { modified: true, etag };
        }
    };
    return { git, store, files, read, lastCommit: () => changes };
}

function request(url, { input, cookie, origin = ORIGIN, method = input ? "POST" : "GET" } = {}) {
    return new Request(ORIGIN + url, {
        method,
        headers: {
            origin,
            ...(cookie && { cookie }),
            ...(input && { "content-type": "application/json" })
        },
        ...(input && { body: JSON.stringify(input) })
    });
}

function mockIdentity(context) {
    const tokens = new Map([["approved", email], ["other", "different@example.test"]]);
    context.mock.method(globalThis, "fetch", async (url, options) => {
        assert.match(url, /^https:\/\/auth\.example\.test\/auth\/v1\//);
        if (url.includes("grant_type=pkce")) {
            const exchange = JSON.parse(options.body);
            assert.ok(exchange.code_verifier.length >= 43);
            if (!tokens.has(exchange.auth_code)) return new Response("", { status: 400 });
            return Response.json({ access_token: exchange.auth_code, expires_in: 3600 });
        }
        const identity = tokens.get(options.headers.authorization.slice(7));
        if (!identity) return new Response("", { status: 401 });
        return Response.json({
            email: identity,
            email_confirmed_at: "2026-01-01T00:00:00Z",
            identities: [{ provider: "google", identity_data: { email: identity, email_verified: true } }]
        });
    });
}

test("the deployed routes gate sessions and enforce same-origin writes", async context => {
    mockIdentity(context);
    const service = makeHandler({ env });
    let response = await service(request("/admin/api?view=session"));
    assert.equal(response.status, 401);
    response = await service(request("/admin/api?view=session", { cookie: "__Host-asu-desk-session=other" }));
    assert.equal(response.status, 403);
    response = await service(request("/admin/api?view=session", { cookie: "__Host-asu-desk-session=approved" }));
    assert.deepEqual(await response.json(), { email });
    response = await service(request("/admin/api", { input: { action: "publish" }, origin: "https://other.example.test" }));
    assert.equal(response.status, 403);
    response = await makeHandler({ env: {} })(request("/admin/api?view=session"));
    assert.equal(response.status, 503);

    response = await service(request("/admin/sign-in", { method: "POST" }));
    assert.equal(response.status, 303);
    const redirect = new URL(response.headers.get("location"));
    assert.equal(redirect.searchParams.get("redirect_to"), ORIGIN + "/admin/auth/callback");
    assert.equal(redirect.searchParams.get("provider"), "google");
    assert.equal(redirect.searchParams.get("code_challenge_method"), "s256");
    const verifier = response.headers.getSetCookie()[0].split(";")[0];
    assert.match(response.headers.getSetCookie()[0], /Secure; HttpOnly; SameSite=Lax/);
    response = await service(request("/admin/auth/callback?code=other", { cookie: verifier }));
    assert.equal(response.headers.get("location"), "/admin/?sign-in=denied");
    assert.equal(response.headers.getSetCookie().length, 1);
    response = await service(request("/admin/auth/callback?code=approved", { cookie: verifier }));
    assert.equal(response.headers.get("location"), "/admin/");
    assert.match(response.headers.getSetCookie()[1], /^__Host-asu-desk-session=approved;/);
});

test("private drafts, canonical content, ordering and publication state work together", async context => {
    mockIdentity(context);
    const fixture = fixtures();
    const service = makeHandler({ env, makeGit: () => fixture.git, makeStore: () => fixture.store });
    const cookie = "__Host-asu-desk-session=approved";
    const get = url => service(request("/admin/api?" + url, { cookie }));
    const post = input => service(request("/admin/api", { input, cookie }));
    const route = "/writings/site-desk-test/";
    const value = {
        type: "writing", title: "A Site Desk test", description: "A short example for the Site Desk regression test.",
        summary: "An example of a newly published piece.", writingTypes: "essay nonfiction", tags: "Notes, Tests",
        keywords: "keyphrase", date: "Enter a date or timeframe", body: '<p>A shelf of books and <a href="/about-me/">a link</a>.</p>'
    };

    let response = await post({ action: "save", route, value, revision: null, draftRevision: null });
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await response.json();
    assert.ok(saved.draftRevision);
    assert.equal(fixture.files.size, 0);
    const list = await (await get("view=catalog")).json();
    assert.deepEqual(list.drafts.map(item => item.route), [route]);
    assert.ok(!list.writings.some(item => item.route === route));
    assert.equal((await post({ action: "save", route, value, revision: null, draftRevision: null })).status, 409);

    response = await post({ action: "publish", route, draftRevision: saved.draftRevision });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).draftClosed, true);
    const newPageFile = "writings/site-desk-test/index.html";
    assert.match(fixture.files.get(newPageFile), /data-reading-body data-search-body/);
    assert.match(fixture.files.get(WRITINGS_FILE), /data-search-terms="keyphrase"/);
    assert.match(fixture.files.get("sitemaps/sitemap-pages.xml"), /writings\/site-desk-test\//);
    assert.equal(fixture.lastCommit().updates.size, 5);
    const pageBefore = await (await get("view=page&route=" + route)).json();
    assert.equal(pageBefore.published, true);
    assert.equal(pageBefore.data.writingTypes, "essay nonfiction");
    assert.equal(pageBefore.data.date, "Enter a date or timeframe");

    const order = await (await get("view=catalog")).json();
    const routes = [...order.writings.map(item => item.route).filter(item => item !== route), route];
    response = await post({ action: "order", collection: "writings", routes, revision: order.orderRevision });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(JSON.parse(fixture.files.get("data/site-order.json")).writings, routes);

    const menu = await (await get("view=navigation")).json();
    menu.links[0].label = "Start here";
    menu.links[0].children.push({ label: "Example", href: route, children: [] });
    response = await post({ action: "navigation", ...menu });
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(fixture.files.get(NAVIGATION_FILE), /data-theme-control/);
    assert.equal(readNavigation(fixture.files.get(NAVIGATION_FILE))[0].children[0].href, route);

    response = await post({ action: "unpublish", route, revision: pageBefore.revision });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(JSON.parse(fixture.files.get(PAGES_FILE))[route].siteDesk.unpublished, true);
    const output = await mkdtemp(path.join(tmpdir(), "asu-desk-test-"));
    context.after(() => rm(output, { recursive: true, force: true }));
    for (const file of [PAGES_FILE, NAVIGATION_FILE, WRITINGS_FILE, "data/site-order.json", newPageFile,
        "sitemaps/sitemap-pages.xml", "sitemaps/sitemap-images.xml"]) {
        await mkdir(path.dirname(path.join(output, file)), { recursive: true });
        await writeFile(path.join(output, file), await fixture.read(file));
    }
    const release = await prepareSiteDeskOutput(output);
    assert.equal(release.hidden.has(route), true);
    await assert.rejects(stat(path.join(output, newPageFile)), { code: "ENOENT" });
    assert.ok(!readNavigation(await readFile(path.join(output, NAVIGATION_FILE), "utf8"))
        .flatMap(item => item.children).some(child => localRoute(child.href) === route));
    assert.doesNotMatch(await readFile(path.join(output, WRITINGS_FILE), "utf8"), /writings\/site-desk-test/);
    assert.doesNotMatch(await readFile(path.join(output, "sitemaps/sitemap-pages.xml"), "utf8"), /writings\/site-desk-test/);

    const infoRoute = "/projects/info-sprawlings/blender/";
    const info = await (await get("view=page&route=" + infoRoute)).json();
    assert.equal(info.data.type, "info");
    const savedInfo = await (await post({
        action: "save", route: infoRoute, revision: info.revision, draftRevision: null,
        value: { ...info.data, title: "Blender Reference" }
    })).json();
    response = await post({ action: "publish", route: infoRoute, draftRevision: savedInfo.draftRevision });
    assert.equal(response.status, 200, await response.clone().text());
    const metadata = JSON.parse(fixture.files.get(INFO_DIRECTORY + "/blender.json"));
    assert.equal(metadata.title, "Blender Reference");
    assert.ok(metadata.relationships.length);
    assert.equal(typeof metadata.topics[0], "object");
    assert.match(fixture.files.get(WRITINGS_FILE), /<h3>Blender Reference<\/h3>/);
    assert.match(fixture.files.get("projects/info-sprawlings/blender/index.html"), /<h1>Blender Reference<\/h1>/);

    const existingRoute = "/writings/autumn/";
    const original = await (await get("view=page&route=" + existingRoute)).json();
    const stale = await (await post({
        action: "save", route: existingRoute, revision: original.revision, draftRevision: null,
        value: { ...original.data, title: "Autumn draft" }
    })).json();
    const pages = JSON.parse(fixture.files.get(PAGES_FILE));
    pages[existingRoute].title = "Edited in GitHub";
    fixture.files.set(PAGES_FILE, JSON.stringify(pages));
    response = await post({ action: "publish", route: existingRoute, draftRevision: stale.draftRevision });
    assert.equal(response.status, 409);
    assert.equal((await (await get("view=page&route=" + existingRoute)).json()).data.title, "Autumn draft");
});

test("the online toolbar prepares footnotes and equations and publishes draft images with the page", async context => {
    mockIdentity(context);
    const fixture = fixtures();
    const service = makeHandler({ env, makeGit: () => fixture.git, makeStore: () => fixture.store });
    const cookie = "__Host-asu-desk-session=approved";
    const post = input => service(request("/admin/api", { cookie, input }));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pV8AAAAASUVORK5CYII=", "base64");
    const upload = (session = {}) => new Request(ORIGIN + "/admin/api?view=media", {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "image/png", ...session },
        body: png
    });
    assert.equal((await service(upload())).status, 401);
    const uploaded = await service(upload({ cookie }));
    assert.equal(uploaded.status, 201, await uploaded.clone().text());
    const { url } = await uploaded.json();
    const file = url.split("/").pop();
    const imageRequest = "/admin/api?view=media&file=" + file;
    assert.equal(fixture.files.has(url.slice(1)), false);
    assert.equal((await service(request(imageRequest))).status, 401);
    const preview = await service(request(imageRequest, { cookie }));
    assert.equal(preview.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);

    const route = "/writings/toolbar-formatting/";
    const body = `<p>Text with a <span class="underlined-text">mark</span> and <s>old text</s>.
        <sup data-site-desk-footnote="Second note" data-source="https://example.com/">[Footnote]</sup>
        <span data-site-desk-latex="x^2">x^2</span></p>
        <ul><li>A list item</li></ul>
        <figure class="writing-figure"><img src="${url}" alt="A test image" data-site-desk-image><figcaption>A caption</figcaption></figure>
        <section class="writing-footnotes"><h2>Footnotes</h2><ol><li id="note-1">First note</li></ol></section>`;
    const value = { type: "writing", title: "Toolbar preview", description: "Distinct description for the Site Desk toolbar test.",
        writingTypes: "essay", body };
    const savedResponse = await post({ action: "save", route, value, revision: null, draftRevision: null });
    assert.equal(savedResponse.status, 200, await savedResponse.clone().text());
    assert.equal(fixture.lastCommit(), null);
    const saved = await savedResponse.json();
    assert.equal(saved.data.body, body);
    const published = await post({ action: "publish", route, draftRevision: saved.draftRevision });
    assert.equal(published.status, 200, await published.clone().text());
    assert.deepEqual(fixture.lastCommit().updates.get(url.slice(1)), png);
    const $ = load(fixture.files.get("writings/toolbar-formatting/index.html"));
    assert.equal($("main .underlined-text").text(), "mark");
    assert.equal($("main s").text(), "old text");
    assert.equal($("main math").length, 1);
    assert.equal($("main .writing-footnotes").length, 1);
    assert.equal($("#note-1").text(), "First note");
    assert.equal($("#desk-ref-2 a").attr("href"), "#desk-note-2");
    assert.equal($("#desk-note-2 .writing-footnote-back").attr("href"), "#desk-ref-2");
    assert.equal($('img[alt="A test image"]').attr("src"), url);

    const opened = await (await service(request("/admin/api?view=page&route=" + route, { cookie }))).json();
    const revised = await (await post({ action: "save", route, revision: opened.revision, draftRevision: null,
        value: { ...opened.data, body: opened.data.body + "<p>Another paragraph.</p>" } })).json();
    const republished = await post({ action: "publish", route, draftRevision: revised.draftRevision });
    assert.equal(republished.status, 200, await republished.clone().text());
    const updated = load(fixture.files.get("writings/toolbar-formatting/index.html"));
    assert.equal(updated("#desk-note-2").length, 1);
    assert.equal(updated("main math").length, 1);
    assert.equal(fixture.lastCommit().updates.has(url.slice(1)), false);
});
test("Site Desk publishes tip cards with safe destinations, escaped text and revision checks", async context => {
    mockIdentity(context);
    const { git, files } = fixtures();
    const service = makeHandler({ env, makeGit: () => git, makeStore: () => ({}) });
    const cookie = "__Host-asu-desk-session=approved";
    const read = async () => (await service(request("/admin/api?view=tips", { cookie }))).json();
    const write = input => service(request("/admin/api", { input: { action: "tips", ...input }, cookie }));
    const initial = await read();
    const row = {
        title: "Test <card>", url: "", handle: "public@example.test", active: true,
        description: "One / two", sort_order: -10, button: "", image_url: ""
    };
    const input = { op: "add", revision: initial.revision, row };
    for (const invalid of [{ url: "javascript:alert(1)" }, { image_url: "//example.test/icon" }, { handle: "" }]) {
        assert.equal((await write({ ...input, row: { ...row, ...invalid } })).status, 400);
    }
    const added = await (await write(input)).json();
    const id = added.selected;
    assert.ok(id);
    const page = () => load(files.get("support/index.html"));
    const first = page()("#leave-a-tip article").first();
    assert.equal(first.find("h3").text(), "Test <card>");
    assert.equal(first.find("p").text(), "One/two public@example.test");
    assert.equal(first.find("[data-copy-payment]").length, 1);
    assert.equal((await write(input)).status, 409);
    const change = async (op, row) => (await write({ op, id, row, revision: (await read()).revision })).json();
    await change("edit", { ...row, url: "https://example.test/pay?a=1&b=2" });
    assert.equal(page()("#leave-a-tip article a").first().attr("href"), "https://example.test/pay?a=1&b=2");
    await change("deactivate");
    assert.equal(page()("#leave-a-tip article").length, initial.rows.filter(r => r.active).length);
    await change("restore");
    assert.equal(page()("#leave-a-tip article").first().find("h3").text(), row.title);
    await change("delete");
    assert.deepEqual((await read()).rows, initial.rows);
    assert.equal(page()("#gift-list").length, 1);
});

test("gift actions require the approved session, accept item URLs and surface conflicts", async context => {
    const cookie = "__Host-asu-desk-session=approved";
    const service = makeHandler({ env, makeGit: () => ({}), makeStore: () => ({}) });
    const calls = [];
    context.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(options.headers.authorization, "Bearer approved");
        if (url.endsWith("/auth/v1/user")) return Response.json({
            email, email_confirmed_at: "2026-01-01", identities: [{ provider: "google", identity_data: { email, email_verified: true } }]
        });
        assert.equal(url, env.SITE_DESK_SUPABASE_URL + "/rest/v1/rpc/site_desk_gifts");
        const { payload } = JSON.parse(options.body);
        calls.push(payload);
        if (payload.op === "purge") return Response.json({ code: "23503" }, { status: 409 });
        return Response.json({ rows: [] });
    });
    assert.equal((await service(request("/admin/api?view=gifts"))).status, 401);
    assert.equal((await service(request("/admin/api?view=gifts", { cookie }))).status, 200);
    const write = input => service(request("/admin/api", { input: { action: "gifts", ...input }, cookie }));
    const id = "11111111-2222-4333-8444-555555555555";
    const row = {
        title: "A / B", description: "", image_url: "", active: true, labels: null, source_stores: [],
        priority: 2, quantity_wanted: 1, sort_order: 3, throne_url: "https://www.throne.com/owner/item/" + id + "/?ref=share"
    };
    assert.equal((await write({ op: "add", row })).status, 200);
    assert.equal(calls.at(-1).row.throne_url, "https://throne.com/owner/item/" + id);
    assert.equal(calls.at(-1).row.title, "A/B");
    for (const invalid of [{ quantity_wanted: 0 }, { throne_url: "https://throne.com/owner" }, { priority: 4 }]) {
        assert.equal((await write({ op: "add", row: { ...row, ...invalid } })).status, 400);
    }
    assert.equal(calls.length, 2);
    const response = await write({ op: "purge", id, revision: "2026-12-30T00:00:00Z" });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /claim history/);
});
