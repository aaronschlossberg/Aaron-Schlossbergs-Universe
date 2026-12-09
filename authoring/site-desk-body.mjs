import { load } from "cheerio";
import { IMAGE_FILE, escapeHtml as esc, imageUrl, mathHtml, safeHref } from "./content-format.mjs";
import { fragments, htmlOptions, replaceElement, replaceInside } from "../scripts/site-desk-layout.mjs";

export const DESK_IMAGE_LIMIT = 4 * 1024 * 1024;
export const DESK_IMAGE_TYPES = {
    jpg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif"
};

export function deskImageFile(url) {
    const prefix = imageUrl("");
    const file = url?.startsWith(prefix) ? url.slice(prefix.length) : "";
    return IMAGE_FILE.test(file) ? file : "";
}

export function equationMarkup(latex, display) {
    if (!latex.trim() || latex.length > 2000) throw new Error("Enter a LaTeX equation under 2,000 characters.");
    try {
        return mathHtml(latex, display);
    } catch {
        throw new Error("That equation contains invalid LaTeX.");
    }
}

function updateFootnotes($, referenceNodes, edits) {
    const generated = $("section[data-site-desk-notes]");
    for (const node of generated) edits.push(replaceElement(node, ""));

    const existing = $("section.writing-footnotes:not([data-site-desk-notes]) > ol").first();
    const end = existing.get(0)?.sourceCodeLocation?.endTag?.startOffset;
    for (const node of existing.children("li[data-site-desk-note-entry]")) edits.push(replaceElement(node, ""));
    if (!referenceNodes.length) return "";

    const count = existing.children("li:not([data-site-desk-note-entry])").length;
    const first = Number(existing.attr("start") || 1);
    const start = (Number.isSafeInteger(first) ? first : 1) + count;
    const notes = referenceNodes.map((node, index) => {
        const note = $(node).attr("data-site-desk-footnote")?.trim();
        const source = $(node).attr("data-source") || "";
        const href = safeHref(source);
        if (!note || note.length > 3000) throw new Error("Write a footnote under 3,000 characters.");
        if (source && !href) throw new Error("Enter a valid footnote source URL.");
        const number = start + index;
        const ref = "desk-ref-" + number;
        const id = "desk-note-" + number;
        edits.push(replaceElement(node,
            `<sup class="writing-citation" id="${ref}" data-site-desk-footnote="${esc(note)}" data-source="${esc(href)}"><a href="#${id}" aria-label="Footnote ${number}">[${number}]</a></sup>`));
        const link = href ? ` <a href="${esc(href)}">Source</a>` : "";
        return `<li id="${id}" data-site-desk-note-entry>${esc(note)}${link} <a class="writing-footnote-back" href="#${ref}" aria-label="Return to footnote ${number} reference">↩</a></li>`;
    }).join("\n");

    if (end !== undefined) {
        edits.push({ start: end, end, html: "\n" + notes + "\n" });
        return "";
    }
    const heading = existing.length ? "Additional footnotes" : "Footnotes";
    return `\n<section class="writing-footnotes" data-site-desk-notes aria-labelledby="site-desk-footnotes-title">
    <h2 id="site-desk-footnotes-title">${heading}</h2>
    <ol start="${start}">
${notes}
    </ol>
</section>`;
}

export function renderDeskBody(source) {
    if (!source.includes("data-site-desk-")) return source;
    const $ = load(source, htmlOptions, false);
    const edits = [];
    const inGeneratedNotes = "section[data-site-desk-notes], li[data-site-desk-note-entry]";
    const equations = $("span[data-site-desk-latex], div[data-site-desk-latex]").toArray()
        .filter(node => !$(node).closest(inGeneratedNotes).length);
    for (const node of equations) {
        const latex = $(node).attr("data-site-desk-latex");
        edits.push(replaceInside(node, equationMarkup(latex, node.name === "div")));
    }
    const references = $("sup[data-site-desk-footnote]").toArray()
        .filter(node => !$(node).closest(inGeneratedNotes).length);
    const footnotes = updateFootnotes($, references, edits);
    return fragments(source, edits) + footnotes;
}
