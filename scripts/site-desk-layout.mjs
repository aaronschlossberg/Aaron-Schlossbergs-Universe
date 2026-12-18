import { load } from "cheerio";

export const ORIGIN = "https://www.aaronschlossberg.com";
export const PAGES_FILE = "data/pages.json";
export const WRITINGS_FILE = "writings/index.html";
export const NAVIGATION_FILE = "_partials/header.html";
export const ORDER_FILE = "data/site-order.json";
export const INFO_DIRECTORY = "data/info-sprawlings";
export const ESSENTIAL_PAGES = new Set(["/updates/", "/", "/404.html", "/gone/", "/site-map/", "/writings/", "/projects/info-sprawlings/"]);
export const htmlOptions = { sourceCodeLocationInfo: true };
export const jsonText = value => JSON.stringify(value, null, 4) + "\n";

export function pageFile(route) {
    if (route === "/404.html") return "404.html";
    if (route !== "/" && !/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)+$/.test(route)) return null;
    return route.slice(1) + "index.html";
}

export function localRoute(value) {
    if (!value || value.startsWith("#")) return null;
    try {
        const url = new URL(value, ORIGIN);
        if (url.origin !== ORIGIN) return null;
        const route = url.pathname.replace(/\/index\.html$/, "/").replace(/([^/.])$/, "$1/");
        return pageFile(route) ? route : null;
    } catch {
        return null;
    }
}

export function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[character]));
}

export function writingCards($) {
    return $("[data-writing-card]").toArray().flatMap(element => {
        const route = localRoute($(element).find(".writings-piece-action[href]").attr("href"));
        return route ? [{ route, element }] : [];
    });
}

export function orderedByRoute(items, order = []) {
    const ranks = new Map(order.map((route, index) => [route, index]));
    return items.toSorted((left, right) =>
        (ranks.get(left.route) ?? Infinity) - (ranks.get(right.route) ?? Infinity));
}

export function fragments(source, replacements) {
    const edits = replacements.filter(Boolean).toSorted((left, right) => right.start - left.start);
    for (const { start, end, html } of edits) {
        source = source.slice(0, start) + html + source.slice(end);
    }
    return source;
}

export function innerSource(source, element) {
    const location = element?.sourceCodeLocation;
    if (!location?.endTag) return null;
    return source.slice(location.startTag.endOffset, location.endTag.startOffset);
}

export function replaceInside(element, html) {
    const location = element?.sourceCodeLocation;
    if (!location?.endTag) return null;
    return { start: location.startTag.endOffset, end: location.endTag.startOffset, html };
}

export function replaceElement(element, html) {
    const location = element?.sourceCodeLocation;
    if (!location) return null;
    return { start: location.startOffset, end: location.endOffset, html };
}

export function readNavigation(source) {
    const $ = load(source, htmlOptions, false);
    const links = [];
    for (const entry of $(".site-nav").children().toArray()) {
        const item = $(entry);
        if (item.is("[data-theme-control]")) continue;
        const link = item.is("a") ? item : item.find(".nav-dropdown-control > a");
        const children = item.find(".nav-dropdown-menu > a").toArray().map(anchor => ({
            label: $(anchor).text().trim(),
            href: $(anchor).attr("href"),
            children: []
        }));
        links.push({
            label: (link.length ? link : item.children("button")).text().trim(),
            href: link.attr("href") || "",
            children
        });
    }
    return links;
}

export function writeNavigation(source, links) {
    const $ = load(source, htmlOptions, false);
    const nav = $(".site-nav").first().get(0);
    const appearance = innerSource(source, nav)?.match(/\s*<div\b[^>]*\bdata-theme-control\b[\s\S]*$/);
    const appearanceElement = $(".site-nav > [data-theme-control]").first().get(0);
    if (!appearance || !appearanceElement) throw new Error("The header is missing its appearance control.");
    const anchor = (link, child) => child
        ? '<a href="' + escapeHtml(link.href) + '"><span class="nav-option-label">' + escapeHtml(link.label) + "</span></a>"
        : '<a class="nav-top-link" href="' + escapeHtml(link.href) + '">' + escapeHtml(link.label) + "</a>";
    const items = links.map((link, index) => {
        if (!link.children.length) return "        " + anchor(link, false);
        const id = "nav-site-menu-" + (index + 1);
        const label = escapeHtml(link.label);
        const toggle = '<button class="nav-dropdown-toggle' + (link.href ? "" : " nav-more-toggle")
            + '" type="button" aria-expanded="false" aria-controls="' + id + '"'
            + (link.href ? ' aria-label="' + label + ' pages"' : "") + ">"
            + (link.href ? "" : label + " ") + '<span class="nav-chevron" aria-hidden="true"></span></button>';
        const control = link.href
            ? '            <div class="nav-dropdown-control">' + anchor(link, false) + toggle + "</div>"
            : "            " + toggle;
        return [
            '        <div class="nav-dropdown">',
            control,
            '            <div class="nav-dropdown-menu" id="' + id + '">',
            ...link.children.map(child => "                " + anchor(child, true)),
            "            </div>",
            "        </div>"
        ].join("\n");
    });
    return fragments(source, [replaceInside(nav, "\n" + items.join("\n") + appearance[0])]);
}
