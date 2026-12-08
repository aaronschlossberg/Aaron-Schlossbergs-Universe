import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { load } from "cheerio";
import {
    fragments, htmlOptions, jsonText, localRoute, NAVIGATION_FILE, ORDER_FILE, orderedByRoute,
    pageFile, PAGES_FILE, readNavigation, replaceElement, replaceInside, WRITINGS_FILE, writingCards,
    writeNavigation
} from "./site-desk-layout.mjs";

export async function prepareSiteDeskOutput(root) {
    const read = file => readFile(path.join(root, file), "utf8");
    const write = (file, text) => writeFile(path.join(root, file), text, "utf8");
    const pages = JSON.parse(await read(PAGES_FILE));
    const optionalOrder = await read(ORDER_FILE).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return "{}";
    });
    const order = JSON.parse(optionalOrder);
    const hidden = new Set(Object.keys(pages).filter(route => pages[route].siteDesk?.unpublished));
    await rm(path.join(root, ORDER_FILE), { force: true });

    const source = await read(WRITINGS_FILE);
    const $catalog = load(source, htmlOptions);
    const cards = writingCards($catalog);
    const live = orderedByRoute(cards.filter(card => !hidden.has(card.route)), order.writings);
    const count = live.length;
    const edits = cards.flatMap(({ element }, index) => live[index]?.element === element
        ? [] : [replaceElement(element, live[index] ? $catalog.html(live[index].element) : "")]);
    const counter = $catalog("[data-writing-results-count]").first();
    const label = count + (count === 1 ? " piece shown" : " pieces shown");
    if (counter.text().trim() !== label) edits.push(replaceInside(counter.get(0), label));
    if (edits.length) await write(WRITINGS_FILE, fragments(source, edits));
    if (!hidden.size) return { hidden, order };

    for (const route of hidden) {
        const file = pageFile(route);
        if (!file) throw new Error("Invalid unpublished page: " + route);
        await rm(path.join(root, file), { force: true });
    }

    const header = await read(NAVIGATION_FILE);
    const oldMenu = readNavigation(header);
    const menu = oldMenu.flatMap(item => {
        const children = item.children.filter(child => !hidden.has(localRoute(child.href)));
        const href = hidden.has(localRoute(item.href)) ? "" : item.href;
        return href || children.length ? [{ ...item, href, children }] : [];
    });
    if (JSON.stringify(menu) !== JSON.stringify(oldMenu)) {
        await write(NAVIGATION_FILE, writeNavigation(header, menu));
    }

    for (const target of ["sitemaps/sitemap-pages.xml", "sitemaps/sitemap-images.xml"]) {
        const source = await read(target);
        const $ = load(source, { xmlMode: true, sourceCodeLocationInfo: true });
        const removals = $("url").toArray().filter(url => hidden.has(localRoute($(url).children("loc").text())));
        if (removals.length) {
            // Cheerio uses htmlparser2 for XML, so apply the changes to the parsed document.
            for (const url of removals) $(url).remove();
            await write(target, $.xml());
        }
    }

    if ([...hidden].some(route => route.startsWith("/compendium/"))) {
        const entries = JSON.parse(await read("data/compendium.json"));
        const published = entries.filter(entry => !hidden.has("/compendium/" + entry.slug + "/"));
        await write("data/compendium.json", jsonText(published));
    }
    const publicPages = Object.fromEntries(Object.entries(pages).filter(([route]) => !hidden.has(route)));
    await write(PAGES_FILE, jsonText(publicPages));
    return { hidden, order };
}

export function removeUnpublishedLinks(source, hidden, sitemap = false) {
    if (![...hidden].some(route => source.includes(route) || source.includes(route.slice(0, -1) + '"'))) {
        return source;
    }
    const $ = load(source, htmlOptions);
    const edits = new Map();
    for (const anchor of $("a[href]").toArray()) {
        if (!hidden.has(localRoute($(anchor).attr("href")))) continue;
        const link = $(anchor);
        const listItem = link.parent("li").get(0);
        const listing = link.closest(".compendium-entry, .writing-related-card").get(0)
            || (link.is(".info-connection-card") ? anchor : null)
            || (sitemap && listItem && $(listItem).children("a").get(0) === anchor ? listItem : null);
        if (listing) {
            edits.set(listing, replaceElement(listing, ""));
            continue;
        }
        const location = anchor.sourceCodeLocation;
        const href = location?.attrs?.href;
        if (href && !edits.has(listItem)) {
            edits.set(anchor, { start: href.startOffset, end: href.endOffset, html: "" });
        }
    }
    return fragments(source, [...edits.values()]);
}
