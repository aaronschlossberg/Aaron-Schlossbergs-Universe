import { createHash, randomUUID } from "node:crypto";
import { load } from "cheerio";
import { CONTENT_CSS, renderPage, WRITING_SCRIPT, writingCard } from "../../authoring/documents.mjs";
import { sectionValue } from "../../authoring/editor-schema.mjs";
import { deskImageFile, renderDeskBody } from "../../authoring/site-desk-body.mjs";
import { normalizeHtmlTypography, normalizeSlashSpacing } from "../../scripts/site-typography.mjs";
import {
    escapeHtml as esc, ESSENTIAL_PAGES, fragments, htmlOptions, INFO_DIRECTORY, innerSource, jsonText,
    localRoute, NAVIGATION_FILE, ORDER_FILE, orderedByRoute, ORIGIN, pageFile, PAGES_FILE, readNavigation,
    replaceInside, WRITINGS_FILE, writingCards, writeNavigation
} from "../../scripts/site-desk-layout.mjs";
import { DeskError } from "./auth.mjs";

const SITEMAP = "sitemaps/sitemap-pages.xml";
const SITE_MAP = "site-map/index.html";
const COMPENDIUM = "data/compendium.json";
const WRITINGS = "/writings/";
const INFO = "/projects/info-sprawlings/";
const RESERVED = new Set(["updates", "admin", "assets", "authoring", "content", "data", "netlify", "scripts", "sitemaps", "supabase", "compendium"]);
const FORM_TYPES = new Set(["writing", "info", "page"]);
const IMAGE_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };
const BODY = "main [data-search-body], main [data-reading-body]";
const fieldValues = {
    title: 200, browserTitle: 300, description: 500, breadcrumb: 200,
    summary: 1000, tags: 3000, writingTypes: 120, keywords: 3000, date: 120,
    entityType: 150, aliases: 2000, relatedTerms: 3000,
    imageUrl: 500, imageAlt: 300, imageWidth: 6, imageHeight: 6
};
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const today = () => new Date().toISOString().slice(0, 10);
const csv = value => [...new Set(value.split(",").map(item => item.trim()).filter(Boolean))];
const text = (root, selector) => root.find(selector).first().text().trim();
const labelList = values => (values || []).map(value => typeof value === "string" ? value : value.name || value.label).filter(Boolean).join(", ");
const parentRoute = route => route.slice(0, route.lastIndexOf("/", route.length - 2) + 1);
const emptyOrder = { writings: [], info: [] };

function infoPath(route) {
    return route.startsWith(INFO) && /^[-a-z0-9]+\/$/.test(route.slice(INFO.length))
        ? INFO_DIRECTORY + "/" + route.slice(INFO.length, -1) + ".json"
        : null;
}

export function requireRoute(route) {
    if (typeof route !== "string" || route.length > 360 || !pageFile(route)) {
        throw new DeskError("Use a site address like /writings/my-story/.");
    }
    return route;
}

export async function snapshot(git) {
    const oid = await git.head();
    const read = (path, options) => git.read(path, oid, options);
    const exists = path => git.exists(path, oid);
    const values = await Promise.all([
        read(PAGES_FILE), read(WRITINGS_FILE), read(ORDER_FILE, { optional: true }), git.list(INFO_DIRECTORY, oid)
    ]);
    const [pagesText, catalogSource, orderText, metadataFiles] = values;
    const pages = JSON.parse(pagesText);
    const $ = load(catalogSource, htmlOptions);
    const cards = new Map(writingCards($).map(card => [card.route, card.element]));
    const info = new Set(metadataFiles.filter(file => /^data\/info-sprawlings\/[a-z0-9-]+\.json$/.test(file))
        .map(file => INFO + file.slice(INFO_DIRECTORY.length + 1, -5) + "/"));
    const order = { ...emptyOrder, ...JSON.parse(orderText || "{}") };
    return { oid, read, exists, pages, pagesText, catalogSource, $, cards, info, order };
}

export function catalog(site) {
    const entry = route => {
        const page = site.pages[route];
        return page && { route, title: page.breadcrumbLabel || page.title, published: !page.siteDesk?.unpublished };
    };
    const writingEntries = [...site.cards].flatMap(([route, card]) => {
        const page = entry(route);
        return page ? [{ ...page, title: text(site.$(card), "h3") || page.title }] : [];
    });
    const writings = orderedByRoute(writingEntries, site.order.writings);
    const info = orderedByRoute([...site.info].sort().map(entry).filter(Boolean), site.order.info);
    const pages = Object.keys(site.pages).filter(pageFile).map(entry).sort((a, b) => a.route.localeCompare(b.route));
    return { writings, info, pages, orderRevision: digest([writings, info]) };
}

function metaValue($, definition, name) {
    const match = definition.find("dt").toArray().find(node => $(node).text().trim() === name);
    return match ? $(match).next("dd") : $();
}

export async function readPage(site, route) {
    requireRoute(route);
    const page = site.pages[route];
    if (!page) return null;
    const source = await site.read(pageFile(route));
    const $ = load(source, htmlOptions);
    const heading = $("main h1").first();
    const body = $(BODY).first();
    const bodySource = page.generatedBy ? null : innerSource(source, body.get(0));
    const card = site.$(site.cards.get(route));
    const info = site.info.has(route) ? JSON.parse(await site.read(infoPath(route))) : null;
    const type = info ? "info" : card.length ? "writing" : "page";
    const cardDate = metaValue(site.$, card, "Published").text().trim()
        || metaValue(site.$, card, "Year").text().trim();
    const data = {
        type,
        title: heading.text().trim() || page.breadcrumbLabel,
        browserTitle: page.title,
        description: page.description,
        breadcrumb: page.breadcrumbLabel,
        body: bodySource,
        summary: info?.summary || text(card, ".writings-piece-summary"),
        tags: info ? labelList(info.topics) : card.find(".writings-piece-tags span").toArray()
            .map(node => site.$(node).text().trim().replace(/^#/, "")).join(", "),
        writingTypes: card.attr("data-writing-types") || "",
        keywords: card.attr("data-search-terms") || "",
        date: cardDate || page.article?.published || "",
        aliases: labelList(info?.aliases),
        relatedTerms: labelList(info?.relatedTerms),
        entityType: info?.entityType || "",
        imageUrl: page.image?.url || "",
        imageAlt: page.image?.alt || "",
        imageWidth: String(page.image?.width || ""),
        imageHeight: String(page.image?.height || ""),
        indexable: !/\bnoindex\b/i.test(page.robots || "")
    };
    const { siteDesk, ...meta } = page;
    const revision = digest([data, heading.html(), card.html(), info, meta, siteDesk?.metadata]);
    const canUnpublish = !ESSENTIAL_PAGES.has(route) && !Object.keys(site.pages).some(path =>
        path !== route && path.startsWith(route) && !site.pages[path].siteDesk?.unpublished);
    return { route, page, source, $, heading, body, card, info, type, data, revision, canUnpublish, published: !siteDesk?.unpublished };
}

export function normalizeForm(value, current) {
    if (!value || !FORM_TYPES.has(value.type) || (current && current.type !== value.type)) {
        throw new DeskError("Choose a valid page type.");
    }
    const next = { type: value.type };
    for (const [name, limit] of Object.entries(fieldValues)) {
        const input = value[name] ?? "";
        if (typeof input !== "string" || input.length > limit) {
            throw new DeskError("One of the page fields exceeds its length limit.");
        }
        next[name] = name === "imageUrl" ? input.trim() : normalizeSlashSpacing(input.trim());
    }
    if (current?.data.body === null) {
        next.body = null;
    } else {
        if (typeof value.body !== "string" || value.body.length > 300_000) {
            throw new DeskError("Page content must be under 300,000 characters.");
        }
        next.body = value.body;
    }
    next.indexable = value.indexable !== false;
    return next;
}

function protectedMarkup($) {
    const features = [];
    const attributes = /^(?:on\w+|srcdoc|style|contenteditable|formaction)$/i;
    for (const element of $("*").toArray()) {
        const node = $(element);
        if (node.is("script, style, iframe, embed, object, form, base, meta, link, template, svg, math")) {
            features.push($.html(element));
        }
        for (const [name, value] of Object.entries(element.attribs || {})) {
            if (attributes.test(name)
                || (/(?:href|src|action|poster)$/i.test(name) && /^(?:javascript|vbscript|data):/i.test(value.replace(/[\u0000-\u0020]/g, "")))) {
                features.push(name + "=" + value);
            }
        }
    }
    return features;
}

function validateBodyIds($) {
    const seen = new Set();
    for (const node of $("[id]").toArray()) {
        const id = $(node).attr("id");
        if (seen.has(id)) throw new DeskError("Page content has a duplicate HTML ID: " + id + ".");
        seen.add(id);
    }
}

function validateBody(body, previous) {
    const newer = load(body, htmlOptions, false);
    const existing = load(previous || "", htmlOptions, false);
    validateBodyIds(newer);
    const allowed = protectedMarkup(existing);
    for (const item of protectedMarkup(newer)) {
        const index = allowed.indexOf(item);
        if (index < 0) {
            throw new DeskError("Use page content markup without new scripts, embeds, inline styles, or executable links.");
        }
        allowed.splice(index, 1);
    }
    // Cheerio follows the browser’s parsing rules. Check the compiled fragment still has readable text.
    if (!newer.root().text().trim()) throw new DeskError("Add some page content before publishing.");
}

function bodyLinks(body) {
    const $ = load(body || "", {}, false);
    return new Set($("[href], [src], [poster]").toArray().flatMap(node =>
        ["href", "src", "poster"].map(name => $(node).attr(name)).filter(Boolean)));
}

async function validateLinks(site, route, urls, changes, readImage) {
    const assets = new Set();
    for (const link of urls) {
        let url;
        try {
            url = new URL(link, ORIGIN + route);
        } catch {
            throw new DeskError("Enter a valid URL for " + link + ".");
        }
        if (url.origin !== ORIGIN) continue;
        const target = localRoute(url.href);
        if (target === route || (target && site.pages[target])) continue;
        let file;
        try {
            file = decodeURIComponent(url.pathname.slice(1));
        } catch {
            throw new DeskError("Invalid encoding in " + link + ".");
        }
        if (file.split("/").some(segment => segment === ".." || segment === ".") || file.includes("\\")) {
            throw new DeskError("Use a valid site asset path for " + link + ".");
        }
        assets.add(file);
    }
    if (assets.size > 30) throw new DeskError("Publish at most 30 new local asset links at a time.");
    const results = await Promise.all([...assets].map(async file => [file, await site.exists(file)]));
    for (const [path, exists] of results) {
        if (exists) continue;
        const file = deskImageFile("/" + path);
        const bytes = file ? await readImage(file) : null;
        if (!bytes) throw new DeskError("The linked site file does not exist: /" + path + ".");
        changes.set(path, Buffer.from(bytes));
    }
}

export async function validateAddress(site, route, type) {
    const parent = parentRoute(route);
    const first = route.split("/")[1];
    if (route === "/" || !route.endsWith("/") || !parent || !site.pages[parent]
        || site.pages[parent].siteDesk?.unpublished || RESERVED.has(first)
        || (type === "writing" && parent !== WRITINGS)
        || (type === "info" && parent !== INFO)
        || (type === "page" && [WRITINGS, INFO].includes(parent))) {
        throw new DeskError("Choose an available address under a published parent page.");
    }
    const [existing, redirects] = await Promise.all([
        site.read(pageFile(route), { optional: true }), site.read("_redirects")
    ]);
    if (existing !== null || redirects.split("\n").some(line => localRoute(line.trim().split(/\s+/)[0]) === route)) {
        throw new DeskError("This address already has a page or redirect.", 409);
    }
}

function imageChange(data, current) {
    const fields = ["imageUrl", "imageAlt", "imageWidth", "imageHeight"];
    if (current && fields.every(field => current.data[field] === data[field])) return undefined;
    if (!data.imageUrl) return null;

    let url;
    try {
        url = new URL(data.imageUrl, ORIGIN);
    } catch {
        throw new DeskError("Enter a valid image address.");
    }
    const type = IMAGE_TYPES[url.pathname.split(".").pop().toLowerCase()];
    const width = Number(data.imageWidth);
    const height = Number(data.imageHeight);
    if (url.protocol !== "https:" || url.username || url.password || !type || !data.imageAlt
        || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
        throw new DeskError("A sharing image needs an HTTPS URL, image alt text, and dimensions in pixels.");
    }
    return { url: url.href, type, width, height, alt: data.imageAlt };
}

function updatePageMarkup(current, data) {
    const { $, heading, body, source } = current;
    const edits = [];
    if (heading.length && data.title !== current.data.title) {
        edits.push(replaceInside(heading.get(0), esc(data.title)));
    }
    if (data.breadcrumb !== current.data.breadcrumb) {
        edits.push(replaceInside($('main nav[aria-label="Breadcrumb"] [aria-current="page"]').get(0), esc(data.breadcrumb)));
    }
    if (data.body !== current.data.body) edits.push(replaceInside(body.get(0), data.body));
    if (current.info) {
        const details = $(".info-detail-meta");
        for (const [name, label] of [["aliases", "Also known as"], ["tags", "Primary topics"], ["entityType", "Knowledge type"]]) {
            if (data[name] === current.data[name]) continue;
            const value = name === "entityType" ? data[name] : csv(data[name]).join(" · ");
            const item = metaValue($, details, label);
            if (item.length) edits.push(replaceInside(item.get(0), esc(value)));
        }
        const deck = $(".info-detail-deck");
        if (deck.length && data.summary !== current.data.summary && deck.text().trim() === current.data.summary) {
            edits.push(replaceInside(deck.get(0), esc(data.summary)));
        }
    }
    return fragments(source, edits);
}

function updateWritingCard(site, current, data, document) {
    if (!current) {
        const marker = "<!-- Site Desk writings -->";
        const source = site.catalogSource;
        if (!source.includes(marker)) throw new DeskError("The Writings catalog is missing its Site Desk marker.", 409);
        const $ = load(writingCard(document), {}, false);
        const card = $("[data-writing-card]").attr("data-writing-types", data.writingTypes.toLowerCase());
        if (data.keywords) card.attr("data-search-terms", data.keywords);
        if (data.date) card.find(".writings-piece-meta dd").text(data.date);
        return source.replace(marker, () => marker + "\n                    " + $.html(card));
    }
    const $ = site.$;
    const card = current.card;
    const edits = [];
    if (data.title !== current.data.title) {
        edits.push(replaceInside(card.find("h3").get(0), esc(data.title)));
        const action = card.find(".writings-piece-action");
        const location = action.get(0)?.sourceCodeLocation?.attrs?.["aria-label"];
        if (location) edits.push({ start: location.startOffset, end: location.endOffset, html: 'aria-label="Read ' + esc(data.title) + '"' });
    }
    if (current.info) return fragments(site.catalogSource, edits);
    if (data.summary !== current.data.summary) {
        edits.push(replaceInside(card.find(".writings-piece-summary").get(0), esc(data.summary)));
    }
    if (data.tags !== current.data.tags) {
        edits.push(replaceInside(card.find(".writings-piece-tags").get(0),
            csv(data.tags).map(tag => "<span>#" + esc(tag.replace(/^#/, "")) + "</span>").join(" ")));
    }
    for (const [field, attribute] of [["writingTypes", "data-writing-types"], ["keywords", "data-search-terms"]]) {
        if (data[field] === current.data[field]) continue;
        const location = card.get(0).sourceCodeLocation;
        const existing = location.attrs?.[attribute];
        const at = location.startTag.endOffset - 1;
        edits.push({
            start: existing?.startOffset ?? at,
            end: existing?.endOffset ?? at,
            html: (existing ? "" : " ") + attribute + '="' + esc(data[field]) + '"'
        });
    }
    if (data.date !== current.data.date) {
        const date = metaValue($, card, "Published").get(0) || metaValue($, card, "Year").get(0);
        edits.push(replaceInside(date, esc(data.date)));
    }
    return fragments(site.catalogSource, edits);
}

async function updateSiteMap(site, route, data, current) {
    const source = await site.read(SITE_MAP);
    const $ = load(source, htmlOptions);
    const links = $(".sitemap-section a[href]").toArray().filter(anchor => localRoute($(anchor).attr("href")) === route);
    if (current) {
        return { source, updated: fragments(source, links.flatMap(anchor => {
            const listItem = $(anchor).parent(".all-pages-list > li");
            const description = listItem.children(".sitemap-page-description").get(0);
            return [
                data.breadcrumb !== current.data.breadcrumb && (listItem.length || $(anchor).text().trim() === current.data.breadcrumb)
                    ? replaceInside(anchor, esc(data.breadcrumb)) : null,
                data.description !== current.data.description && description
                    ? replaceInside(description, ": " + esc(data.description)) : null
            ];
        })) };
    }
    const list = $(".all-pages-list").get(0);
    const branch = route.split("/").length === 3 ? "/" : "├─┤".repeat(route.split("/").length - 3);
    if (!list?.sourceCodeLocation?.endTag) throw new DeskError("The site map is missing its page list.", 409);
    const at = list.sourceCodeLocation.endTag.startOffset;
    return {
        source,
        updated: fragments(source, [{
            start: at, end: at,
            html: '<li><span class="sitemap-branch" aria-hidden="true">' + branch + '</span><a href="'
                + esc(route) + '">' + esc(data.breadcrumb) + '</a><small class="sitemap-page-description">: '
                + esc(data.description) + "</small></li>\n"
        }])
    };
}

function publicMetadata(current, data, config, image, document) {
    const page = { ...current?.page };
    const newTitle = document ? document.title + " | " + config.siteName : data.title + " | " + config.siteName;
    page.title = data.browserTitle || newTitle;
    page.description = data.description;
    page.breadcrumbLabel = data.breadcrumb || data.title;
    if (page.siteDesk?.unpublished) {
        page.siteDesk = { ...page.siteDesk };
        delete page.siteDesk.unpublished;
        if (!Object.keys(page.siteDesk).length) delete page.siteDesk;
    }
    if (data.indexable !== current?.data.indexable || !current) {
        if (data.indexable) {
            delete page.robots;
            delete page.canonical;
        } else {
            page.robots = "noindex, follow";
            page.canonical = false;
        }
    }
    if (image === null) delete page.image;
    if (image) page.image = image;
    if (document) {
        page.extraStyles = [CONTENT_CSS];
        if (data.type === "writing") page.extraScripts = [WRITING_SCRIPT];
        if (data.type !== "page") {
            page.ogType = "article";
            page.article = { published: document.date, modified: document.date };
        }
    } else if (page.schemaNodes) {
        page.schemaNodes = page.schemaNodes.map(node => {
            const next = { ...node };
            if (node.headline === current.data.title) next.headline = data.title;
            if (node.name === current.data.title) next.name = data.title;
            if (node.description === current.data.description) next.description = data.description;
            return next;
        });
    }
    if (page.generatedBy === "compendium") {
        // The Compendium build owns the generated file and its baseline metadata.
        const overrides = { ...page.siteDesk?.metadata };
        for (const name of ["title", "description", "breadcrumbLabel", "robots", "canonical", "image"]) {
            if (JSON.stringify(page[name]) !== JSON.stringify(current.page[name])) overrides[name] = page[name] ?? null;
        }
        if (Object.keys(overrides).length) page.siteDesk = { ...page.siteDesk, metadata: overrides };
    }
    return page;
}

export async function publication(site, route, current, data, readImage = async () => null) {
    if (!data.title || !data.description) throw new DeskError("Add a title and a search description before publishing.");
    if (Object.entries(site.pages).some(([url, page]) =>
        url !== route && page.description.trim().toLowerCase() === data.description.toLowerCase())) {
        throw new DeskError("Another page uses this search description. Enter a distinct description.");
    }
    if (!current) await validateAddress(site, route, data.type);
    const bodyChanged = data.body !== null && data.body !== current?.data.body;
    let body = data.body;
    if (bodyChanged) {
        validateBody(body, current?.data.body);
        try {
            body = renderDeskBody(body);
        } catch (error) {
            throw new DeskError(error.message);
        }
        if (body.length > 300_000) throw new DeskError("Formatted page content must be under 300,000 characters.");
        if (body !== data.body) validateBodyIds(load(body, htmlOptions, false));
    }
    if (data.type === "info" && !data.entityType) throw new DeskError("Enter a knowledge type for this Info Sprawling.");
    if (data.type === "writing" && !/^[a-z]+(?: [a-z]+)*$/i.test(data.writingTypes)) {
        throw new DeskError("Enter space-separated writing types, such as essay nonfiction.");
    }

    const changes = new Map();
    const put = (target, value, before) => { if (value !== before) changes.set(target, value); };
    const normalized = { ...data, body, breadcrumb: data.breadcrumb || data.title, summary: data.summary || data.description };
    const image = imageChange(data, current);
    if (bodyChanged || image) {
        const previous = bodyLinks(current?.data.body);
        const added = new Set(bodyChanged ? [...bodyLinks(body)].filter(link => !previous.has(link)) : []);
        if (image) added.add(image.url);
        await validateLinks(site, route, added, changes, readImage);
    }
    const config = JSON.parse(await site.read("data/config.json"));
    const document = current ? null : {
        id: randomUUID(),
        type: data.type,
        section: sectionValue(parentRoute(route)),
        slug: route.slice(parentRoute(route).length, -1),
        title: data.title,
        description: normalized.summary,
        date: /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : today(),
        writingType: (data.writingTypes.split(" ")[0] || "essay").toLowerCase(),
        tags: data.tags,
        entityType: data.entityType,
        aliases: data.aliases
    };
    const page = publicMetadata(current, normalized, config, image, document);
    put(PAGES_FILE, jsonText({ ...site.pages, [route]: page }), site.pagesText);

    if (!current) {
        const shareDialog = data.type === "writing" ? await site.read("authoring/writing-share.html") : "";
        let html = renderPage(document, { config, pages: site.pages, shareDialog, bodyHtml: body }).html;
        if (normalized.breadcrumb !== data.title) {
            const rendered = load(html, htmlOptions);
            const crumb = rendered('main nav[aria-label="Breadcrumb"] [aria-current="page"]').get(0);
            html = fragments(html, [replaceInside(crumb, esc(normalized.breadcrumb))]);
        }
        put(pageFile(route), html, null);
        const xml = await site.read(SITEMAP);
        if (!xml.includes("</urlset>")) throw new DeskError("The XML sitemap is missing its closing element.", 409);
        put(SITEMAP, xml.replace("</urlset>", "    <url><loc>" + esc(config.baseUrl + route)
            + "</loc><lastmod>" + today() + "</lastmod></url>\n</urlset>"), xml);
    } else {
        const updated = updatePageMarkup(current, normalized);
        if (updated !== current.source) put(pageFile(route), normalizeHtmlTypography(updated), current.source);
        if (current.page.generatedBy === "compendium" && current.data.title !== data.title) {
            const source = await site.read(COMPENDIUM);
            const entries = JSON.parse(source);
            const entry = entries.find(item => "/compendium/" + item.slug + "/" === route);
            if (!entry) throw new DeskError("This Compendium entry has no matching source record.", 409);
            entry.term = data.title;
            put(COMPENDIUM, jsonText(entries), source);
        }
    }

    if (data.type === "writing" || current?.card.length) {
        const updated = updateWritingCard(site, current, normalized, document);
        if (updated !== site.catalogSource) put(WRITINGS_FILE, normalizeHtmlTypography(updated), site.catalogSource);
    }
    if (data.type === "info") {
        const before = current?.info;
        const item = { ...before };
        if (!before) {
            Object.assign(item, {
                schemaVersion: 1, id: "article--" + document.slug, slug: document.slug, url: route,
                primarySection: "info-sprawlings", collections: ["info-sprawlings"], dateCreated: document.date
            });
        }
        Object.assign(item, { title: data.title, entityType: data.entityType, summary: normalized.summary });
        for (const [field, metadata] of [["aliases", "aliases"], ["tags", "topics"], ["relatedTerms", "relatedTerms"]]) {
            if (!before || data[field] !== current.data[field]) {
                const previous = item[metadata] || [];
                item[metadata] = csv(data[field]).map(label =>
                    previous.find(entry => (typeof entry === "string" ? entry : entry.name || entry.label) === label) ?? label);
            }
        }
        if (!before || jsonText(item) !== jsonText(before) || data.body !== current.data.body) {
            item.dateModified = today();
            put(infoPath(route), jsonText(item), before && jsonText(before));
        }
    }
    if (!current || normalized.breadcrumb !== current.data.breadcrumb || data.description !== current.data.description) {
        const { source, updated } = await updateSiteMap(site, route, normalized, current);
        put(SITE_MAP, updated, source);
    }
    return changes;
}

export function unpublish(site, current) {
    if (!current?.canUnpublish) throw new DeskError("This page serves the site itself or has published child pages.");
    if (!current.published) return new Map();
    const page = { ...current.page, siteDesk: { ...current.page.siteDesk, unpublished: true } };
    return new Map([[PAGES_FILE, jsonText({ ...site.pages, [current.route]: page })]]);
}

export async function navigation(site) {
    const source = await site.read(NAVIGATION_FILE);
    return { source, links: readNavigation(source), revision: digest(source) };
}

export function navigationChanges(site, current, value) {
    function link(entry, depth = 0) {
        const label = typeof entry?.label === "string" ? normalizeSlashSpacing(entry.label.trim()) : "";
        const href = typeof entry?.href === "string" ? entry.href.trim() : "";
        const children = entry?.children;
        if (!label || label.length > 100 || href.length > 400 || !Array.isArray(children)
            || children.length > 35 || (depth && children.length) || (!href && !children.length)) {
            throw new DeskError("Every navigation item needs a label and a destination or dropdown links.");
        }
        if (href) {
            const route = localRoute(href);
            if (!(href.startsWith("/") && !href.startsWith("//") && route && site.pages[route]
                    && !site.pages[route].siteDesk?.unpublished) && !/^https:\/\/[^/\s]+(?:[/?#].*)?$/i.test(href)) {
                throw new DeskError("Use a published site path or an HTTPS link for " + label + ".");
            }
        }
        return { label, href, children: children.map(child => link(child, depth + 1)) };
    }
    if (!Array.isArray(value) || value.length > 35) throw new DeskError("The navigation can hold up to 35 top-level items.");
    const links = value.map(item => link(item));
    if (JSON.stringify(links) === JSON.stringify(current.links)) return new Map();
    return new Map([[NAVIGATION_FILE, normalizeHtmlTypography(writeNavigation(current.source, links))]]);
}

export function orderingChanges(site, collection, routes) {
    const lists = catalog(site);
    const current = Object.hasOwn(emptyOrder, collection) ? lists[collection].map(item => item.route) : [];
    if (!Array.isArray(routes) || routes.length !== current.length || new Set(routes).size !== current.length
        || !routes.every(route => current.includes(route))) {
        throw new DeskError("Reload the collection before saving its order.", 409);
    }
    if (JSON.stringify(current) === JSON.stringify(routes)) return new Map();
    return new Map([[ORDER_FILE, jsonText({ ...site.order, [collection]: routes })]]);
}
