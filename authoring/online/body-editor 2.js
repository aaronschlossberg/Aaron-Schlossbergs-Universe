import { load } from "cheerio";
import { escapeHtml as esc, safeHref } from "../content-format.mjs";
import { DESK_IMAGE_LIMIT, DESK_IMAGE_TYPES, deskImageFile, equationMarkup, renderDeskBody } from "../site-desk-body.mjs";
import { htmlOptions, innerSource } from "../../scripts/site-desk-layout.mjs";

const inline = {
    bold: ['<span class="bold-text">', "</span>", "Bold text", "span.bold-text"],
    italic: ['<span class="italic-text">', "</span>", "Italic text", "span.italic-text"],
    underline: ['<span class="underlined-text">', "</span>", "Underlined text", "span.underlined-text"],
    strike: ["<s>", "</s>", "Strikethrough text", "s"],
    subscript: ["<sub>", "</sub>", "Subscript", "sub"],
    superscript: ["<sup>", "</sup>", "Superscript", "sup:not([data-site-desk-footnote])"]
};
const blocks = { paragraph: "p", h2: "h2", h3: "h3", h4: "h4", blockquote: "blockquote" };
const paragraphStyle = "p, h2, h3, h4";
const inserts = {
    link: "a",
    image: "figure.writing-figure",
    footnote: "sup[data-site-desk-footnote]",
    equation: "[data-site-desk-latex]"
};
const imageTypes = new Set(Object.values(DESK_IMAGE_TYPES));
const mediaApi = "/admin/api?view=media";
const historyLimit = 60;

function within(source, range, selector) {
    const $ = load(source, htmlOptions, false);
    const element = $(selector).toArray().find(node => {
        const loc = node.sourceCodeLocation;
        return loc?.endTag && loc.startOffset <= range.start && range.start < loc.endOffset && range.end <= loc.endOffset;
    });
    if (!element) return null;
    const { startOffset, endOffset } = element.sourceCodeLocation;
    return { node: $(element), range: { start: startOffset, end: endOffset }, html: innerSource(source, element) };
}

function listItems(source) {
    const $ = load(source, htmlOptions, false);
    const items = $.root().contents().toArray().filter(node => node.type !== "text" || node.data.trim());
    if (items.length && items.every(node => /^(p|h[2-4])$/.test(node.name || ""))) {
        return items.map(node => innerSource(source, node) ?? $(node).html());
    }
    return source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function address(value) {
    const href = safeHref(value.trim());
    if (!href) throw new Error("Enter a valid URL, site path, or #section.");
    return href;
}

async function uploadImage(file) {
    if (!imageTypes.has(file.type)) throw new Error("Choose a JPG, PNG, WebP, or GIF image.");
    if (file.size > DESK_IMAGE_LIMIT) throw new Error("Choose an image up to 4 MB.");
    try {
        const bitmap = await createImageBitmap(file);
        bitmap.close();
    } catch {
        throw new Error("That image could not be read.");
    }
    const response = await fetch(mediaApi, {
        method: "POST",
        headers: { "content-type": file.type },
        body: file
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !deskImageFile(result?.url)) {
        throw new Error(result?.error || "Site Desk could not upload this image.");
    }
    return result.url;
}

async function imageMarkup(fields, pending) {
    const alt = fields.alt.value.trim();
    if (!alt) throw new Error("Describe the image in the alt text field.");
    const file = fields.file.files[0] || pending.file;
    const value = fields.src.value.trim();
    let src = safeHref(value);
    if (!file && (!src || !/^(?:https:\/\/|\/)/i.test(src))) {
        throw new Error("Choose an image file, HTTPS URL, or site asset path.");
    }
    if (file) src = await uploadImage(file);
    const uploaded = file || (pending.imageSource === src && pending.uploaded);
    const caption = fields.caption.value.trim();
    return '<figure class="writing-figure writing-figure--wide">' +
        `<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async"${uploaded ? " data-site-desk-image" : ""}>` +
        (caption ? `<figcaption>${esc(caption)}</figcaption>` : "") + "</figure>";
}

async function insertMarkup(fields, pending) {
    if (pending.kind === "link") {
        const href = address(fields.href.value);
        const label = fields.label.value.trim();
        const text = label && label === pending.label ? pending.html : esc(label || href);
        return `<a href="${esc(href)}">${text}</a>`;
    }
    if (pending.kind === "image") return imageMarkup(fields, pending);
    if (pending.kind === "footnote") {
        const note = fields.note.value.trim();
        if (!note) throw new Error("Write the footnote before inserting it.");
        const source = fields.source.value.trim();
        return `<sup data-site-desk-footnote="${esc(note)}" data-source="${source ? esc(address(source)) : ""}">[Footnote]</sup>`;
    }
    const latex = fields.latex.value.trim();
    const display = fields.display.checked;
    equationMarkup(latex, display);
    const tag = display ? 'div class="studio-display-math"' : "span";
    return `<${tag} data-site-desk-latex="${esc(latex)}">${esc(latex)}</${display ? "div" : "span"}>`;
}

export function createBodyEditor(body, markDirty) {
    const byId = id => document.getElementById(id);
    const toolbar = byId("format-bar");
    const form = byId("insert-form");
    const fields = form.elements;
    const dialog = byId("insert-dialog");
    const undo = [];
    const redo = [];
    let previous = snapshot();
    let beforeInput = null;
    let pending;
    let inserting = false;

    function selection() {
        return { start: body.selectionStart, end: body.selectionEnd };
    }

    function snapshot() {
        return { value: body.value, ...selection() };
    }

    function report(id, message = "") {
        const element = byId(id);
        element.textContent = message;
        element.hidden = !message;
    }

    function historyButtons() {
        toolbar.querySelector('[data-history="undo"]').disabled = !undo.length;
        toolbar.querySelector('[data-history="redo"]').disabled = !redo.length;
    }

    function remember(before) {
        undo.push(before);
        if (undo.length > historyLimit) undo.shift();
        redo.length = 0;
        historyButtons();
    }

    function updateSelection(start, end) {
        body.focus();
        body.setSelectionRange(start, end);
        previous = snapshot();
        beforeInput = null;
        report("format-status");
        markDirty();
    }

    function replace(range, html, start = html.length, end = start) {
        if (body.value.length - (range.end - range.start) + html.length > body.maxLength) {
            throw new Error("Page content must be under 300,000 characters.");
        }
        if (body.value.slice(range.start, range.end) === html) return;
        remember(snapshot());
        body.setRangeText(html, range.start, range.end);
        updateSelection(range.start + start, range.start + end);
    }

    function restore(direction) {
        const [from, to] = direction === "undo" ? [undo, redo] : [redo, undo];
        const saved = from.pop();
        if (!saved) return;
        to.push(snapshot());
        body.value = saved.value;
        updateSelection(saved.start, saved.end);
        historyButtons();
    }

    function format(kind) {
        const range = selection();
        if (inline[kind]) {
            const [start, end, placeholder, selector] = inline[kind];
            const selected = body.value.slice(range.start, range.end);
            const styled = within(body.value, range, selector);
            if (styled && (selected === styled.html || selected === body.value.slice(styled.range.start, styled.range.end))
                && body.value.slice(styled.range.start, styled.range.end) === start + styled.html + end) {
                replace(styled.range, styled.html, 0, styled.html.length);
                return;
            }
            const text = selected || placeholder;
            replace(range, start + text + end, start.length, start.length + text.length);
            return;
        }
        const match = within(body.value, range, paragraphStyle);
        const target = match?.range || range;
        const text = match?.html || body.value.slice(range.start, range.end);
        if (kind === "divider") {
            replace({ start: target.end, end: target.end }, "\n<hr>\n");
        } else if (kind === "bulletList" || kind === "orderedList") {
            const tag = kind === "bulletList" ? "ul" : "ol";
            const content = (text.trim() ? listItems(text) : ["List item"])
                .map(item => `    <li>${item}</li>`).join("\n");
            replace(target, `<${tag}>\n${content}\n</${tag}>`);
        } else if (kind === "codeBlock") {
            replace(target, `<pre><code>${esc(text || "Code")}</code></pre>`);
        } else {
            const tag = blocks[kind];
            const content = text || (kind === "paragraph" ? "Paragraph" : kind === "blockquote" ? "Quotation" : "Heading");
            const prefix = tag === "blockquote" ? "<blockquote><p>" : `<${tag}>`;
            const suffix = tag === "blockquote" ? "</p></blockquote>" : `</${tag}>`;
            replace(target, prefix + content + suffix, prefix.length, prefix.length + content.length);
        }
    }

    function previewEquation() {
        const preview = byId("equation-example");
        const latex = fields.latex.value.trim();
        preview.hidden = !latex;
        preview.replaceChildren();
        if (!latex) return;
        try {
            preview.innerHTML = equationMarkup(latex, fields.display.checked);
        } catch (error) {
            preview.textContent = error.message;
        }
    }

    function openInsert(kind, file = null) {
        if (dialog.open) return;
        const range = selection();
        const match = file ? null : within(body.value, range, inserts[kind]);
        const selected = body.value.slice(range.start, range.end);
        const editing = match?.node;
        const image = editing?.find("img").first();
        const html = match?.html ?? selected;
        const label = load(html, {}, false).root().text().trim().slice(0, 500);
        pending = {
            kind, file, html, label, editing: Boolean(match),
            range: match?.range || (kind === "footnote" ? { start: range.end, end: range.end } : range),
            imageSource: image?.attr("src"),
            uploaded: image?.is("[data-site-desk-image]")
        };
        form.reset();
        byId("insert-title").textContent = (match ? "Edit " : "Insert ") + kind;
        byId("submit-insert").textContent = match ? "Apply" : "Insert";
        byId("remove-insert").hidden = !match;
        for (const panel of form.querySelectorAll("[data-fields]")) panel.hidden = panel.dataset.fields !== kind;
        fields.href.value = kind === "link" ? editing?.attr("href") || "" : "";
        fields.label.value = label;
        fields.src.value = pending.imageSource || "";
        fields.alt.value = image?.attr("alt") || "";
        fields.caption.value = editing?.find("figcaption").text() || "";
        fields.note.value = editing?.attr("data-site-desk-footnote") || "";
        fields.source.value = editing?.attr("data-source") || "";
        fields.latex.value = editing?.attr("data-site-desk-latex") || "";
        fields.display.checked = Boolean(kind === "equation" && editing?.is("div"));
        byId("chosen-file").textContent = file?.name || "JPG, PNG, WebP, or GIF up to 4 MB.";
        report("insert-error");
        previewEquation();
        dialog.showModal();
        form.querySelector("[data-fields]:not([hidden]) input, [data-fields]:not([hidden]) textarea")?.focus();
    }

    function attempt(command) {
        try {
            command();
        } catch (error) {
            report("format-status", error.message);
        }
    }

    toolbar.addEventListener("click", event => {
        const button = event.target.closest("button");
        if (!button) return;
        const { format: style, insert, history } = button.dataset;
        if (style) attempt(() => format(style));
        if (insert) openInsert(insert);
        if (history) restore(history);
    });
    byId("block-style").addEventListener("change", event => {
        const style = event.target.value;
        if (style) attempt(() => format(style));
        event.target.value = "";
    });
    body.addEventListener("beforeinput", event => {
        if (event.cancelable && ["historyUndo", "historyRedo"].includes(event.inputType)) {
            event.preventDefault();
            restore(event.inputType === "historyUndo" ? "undo" : "redo");
        } else {
            beforeInput = snapshot();
        }
    });
    body.addEventListener("input", () => {
        const before = beforeInput || previous;
        if (before.value !== body.value) remember(before);
        beforeInput = null;
        previous = snapshot();
        report("format-status");
    });
    body.addEventListener("keydown", event => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
        const key = event.key.toLowerCase();
        const style = event.shiftKey ? { s: "strike" }[key] : { b: "bold", i: "italic", u: "underline" }[key];
        if (!style && key !== "z" && key !== "y") return;
        event.preventDefault();
        event.stopPropagation();
        if (style) attempt(() => format(style));
        else restore(key === "y" || event.shiftKey ? "redo" : "undo");
    });
    for (const [eventName, dataKey] of [["paste", "clipboardData"], ["drop", "dataTransfer"]]) {
        body.addEventListener(eventName, event => {
            const file = [...(event[dataKey]?.files || [])].find(item => imageTypes.has(item.type));
            if (!file) return;
            event.preventDefault();
            openInsert("image", file);
        });
    }

    function busy(value) {
        inserting = value;
        for (const button of form.querySelectorAll("button")) button.disabled = value;
    }
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (inserting) return;
        busy(true);
        report("insert-error");
        try {
            const markup = await insertMarkup(fields, pending);
            const blockInsert = pending.kind === "image" || (pending.kind === "equation" && markup.startsWith("<div "));
            const range = pending.range;
            const paragraph = blockInsert
                ? within(body.value, { start: range.start, end: range.start }, paragraphStyle)
                : null;
            if (paragraph) {
                const { start, end } = paragraph.range;
                const block = "\n" + markup + "\n";
                if (pending.editing && range.end <= end) {
                    const text = body.value.slice(start, range.start) + body.value.slice(range.end, end);
                    replace(paragraph.range, text + block);
                } else {
                    replace({ start: end, end }, block);
                }
            } else {
                replace(range, markup);
            }
            dialog.close();
            body.focus();
        } catch (error) {
            report("insert-error", error.message);
        } finally {
            busy(false);
        }
    });
    byId("remove-insert").addEventListener("click", () => {
        replace(pending.range, pending.kind === "link" ? pending.html : "");
        dialog.close();
        body.focus();
    });
    byId("cancel-insert").addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => {
        if (inserting) event.preventDefault();
    });
    fields.latex.addEventListener("input", previewEquation);
    fields.display.addEventListener("change", previewEquation);

    return {
        reset({ preserveHistory = false } = {}) {
            if (!preserveHistory || previous.value !== body.value) {
                undo.length = 0;
                redo.length = 0;
            }
            previous = snapshot();
            beforeInput = null;
            historyButtons();
            report("format-status");
        }
    };
}

function dataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => resolve(reader.result));
        reader.addEventListener("error", () => reject(reader.error));
        reader.readAsDataURL(blob);
    });
}

export async function previewBody(source) {
    const content = document.createElement("template");
    content.innerHTML = renderDeskBody(source);
    for (const node of content.content.querySelectorAll("script, iframe, form, style, object, embed, base, meta, link, template, svg")) node.remove();
    for (const node of content.content.querySelectorAll("*")) {
        for (const attribute of [...node.attributes]) {
            if (/^on|^(?:href|srcdoc|style)$/i.test(attribute.name)) node.removeAttribute(attribute.name);
        }
    }
    await Promise.all([...content.content.querySelectorAll("img[data-site-desk-image]")].map(async image => {
        const file = deskImageFile(image.getAttribute("src"));
        if (!file) return;
        const response = await fetch(mediaApi + "&file=" + encodeURIComponent(file), { cache: "no-store" }).catch(() => null);
        if (response?.ok && imageTypes.has(response.headers.get("content-type"))) image.src = await dataUrl(await response.blob());
    }));
    return content.innerHTML;
}
