import { load } from "cheerio";
import { escapeHtml as esc, safeHref } from "../content-format.mjs";
import { DESK_IMAGE_LIMIT, DESK_IMAGE_TYPES, deskImageFile, equationMarkup } from "../site-desk-body.mjs";
import { htmlOptions, innerSource } from "../../scripts/site-desk-layout.mjs";
import { createVisualBody, visualToggles } from "./visual-body.js";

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
    image: "figure.writing-figure:has(img)",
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

export function createBodyEditor(body, frame, { markDirty, save }) {
    const byId = id => document.getElementById(id);
    const toolbar = byId("format-bar");
    const form = byId("insert-form");
    const fields = form.elements;
    const dialog = byId("insert-dialog");
    const undo = [];
    const redo = [];
    let view = "visual";
    let visualAvailable = true;
    let previous;
    let beforeInput = null;
    let pending;
    let inserting = false;
    let applying = false;

    const visual = createVisualBody(frame, {
        mediaApi,
        events: {
            beforeinput: rememberInput,
            input: () => { if (!applying) syncVisual(beforeInput || previous); },
            keydown,
            paste: transfer,
            drop: transfer,
            dblclick: editObject
        },
        updateControls: formattingButtons,
        unavailable() {
            visualAvailable = false;
            show(view);
        }
    });
    previous = snapshot();

    function selection() {
        return { start: body.selectionStart, end: body.selectionEnd };
    }

    function snapshot() {
        return { value: body.value, ...selection(), visualSelection: view === "visual" ? visual.bookmark() : null };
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

    function formattingButtons() {
        for (const kind of visualToggles) {
            const button = toolbar.querySelector('[data-format="' + kind + '"]');
            if (view === "visual") button.setAttribute("aria-pressed", String(visual.isActive(kind)));
            else button.removeAttribute("aria-pressed");
        }
    }

    function show(next) {
        view = next === "visual" && visualAvailable ? "visual" : "html";
        frame.hidden = view !== "visual";
        body.hidden = view !== "html";
        for (const button of document.querySelectorAll("[data-editor-view]")) {
            button.setAttribute("aria-pressed", String(view === button.dataset.editorView));
            button.disabled = button.dataset.editorView === "visual" && !visualAvailable;
        }
        if (view === "visual") visual.setValue(body.value);
        previous = snapshot();
        beforeInput = null;
        report("format-status", next === "visual" && !visualAvailable
            ? "The visual editor could not load. You can edit the HTML here."
            : "");
        formattingButtons();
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
        if (view === "visual") {
            visual.setValue(body.value, { force: true, selection: saved.visualSelection });
            visual.focus();
            beforeInput = null;
            previous = snapshot();
            report("format-status");
            markDirty();
            formattingButtons();
        } else {
            updateSelection(saved.start, saved.end);
        }
        historyButtons();
    }

    function syncVisual(before) {
        const html = visual.value();
        beforeInput = null;
        if (html.length > body.maxLength) {
            visual.setValue(body.value, { force: true, selection: before.visualSelection });
            report("format-status", "Page content must be under 300,000 characters.");
            return false;
        }
        if (body.value !== html) {
            remember(before);
            body.value = html;
            markDirty();
        }
        previous = snapshot();
        report("format-status");
        formattingButtons();
        return true;
    }

    function changeVisual(command) {
        const before = snapshot();
        applying = true;
        try {
            command();
        } finally {
            applying = false;
        }
        if (!syncVisual(before)) throw new Error("Page content must be under 300,000 characters.");
    }

    function format(kind) {
        if (view === "visual") {
            changeVisual(() => visual.format(kind));
            return;
        }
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

    function htmlInsertion(kind, file) {
        const range = selection();
        const match = file ? null : within(body.value, range, inserts[kind]);
        return {
            html: match?.html ?? body.value.slice(range.start, range.end),
            markup: match ? body.value.slice(match.range.start, match.range.end) : "",
            range: match?.range || (kind === "footnote" ? { start: range.end, end: range.end } : range)
        };
    }

    function openInsert(kind, file = null, node = null) {
        if (dialog.open) return;
        const context = view === "visual"
            ? visual.insertion(inserts[kind], { file, node, after: kind === "footnote" })
            : htmlInsertion(kind, file);
        if (!context) return;
        const { html, markup } = context;
        const $ = load(markup, {}, false);
        const editing = $(inserts[kind]).first();
        const image = editing.find("img").first();
        const label = load(html, {}, false).root().text().trim().slice(0, 500);
        pending = {
            ...context, kind, file, label, editing: Boolean(editing.length),
            imageSource: image.attr("src"),
            uploaded: image.is("[data-site-desk-image]")
        };
        form.reset();
        byId("insert-title").textContent = (pending.editing ? "Edit " : "Insert ") + kind;
        byId("submit-insert").textContent = pending.editing ? "Apply" : "Insert";
        byId("remove-insert").hidden = !pending.editing;
        for (const panel of form.querySelectorAll("[data-fields]")) panel.hidden = panel.dataset.fields !== kind;
        fields.href.value = kind === "link" ? editing.attr("href") || "" : "";
        fields.label.value = label;
        fields.src.value = pending.imageSource || "";
        fields.alt.value = image.attr("alt") || "";
        fields.caption.value = editing.find("figcaption").text() || "";
        fields.note.value = editing.attr("data-site-desk-footnote") || "";
        fields.source.value = editing.attr("data-source") || "";
        fields.latex.value = editing.attr("data-site-desk-latex") || "";
        fields.display.checked = kind === "equation" && editing.is("div");
        byId("chosen-file").textContent = file?.name || "JPG, PNG, WebP, or GIF up to 4 MB.";
        report("insert-error");
        previewEquation();
        dialog.showModal();
        form.querySelector("[data-fields]:not([hidden]) input, [data-fields]:not([hidden]) textarea")?.focus();
    }

    function editObject(event) {
        const target = event.target;
        const equation = target.closest(inserts.equation);
        const note = target.closest(inserts.footnote);
        const image = target.closest("img")?.closest(inserts.image);
        if (equation || note || image) openInsert(equation ? "equation" : note ? "footnote" : "image", null, equation || note || image);
    }

    function attempt(command) {
        try {
            command();
        } catch (error) {
            report("format-status", error.message);
        }
    }

    toolbar.addEventListener("mousedown", event => {
        if (view === "visual" && event.target.closest("button")) event.preventDefault();
    });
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
    function rememberInput(event) {
        if (applying) return;
        if (event.cancelable && ["historyUndo", "historyRedo"].includes(event.inputType)) {
            event.preventDefault();
            restore(event.inputType === "historyUndo" ? "undo" : "redo");
        } else {
            beforeInput = snapshot();
        }
    }
    body.addEventListener("beforeinput", rememberInput);
    body.addEventListener("input", () => {
        const before = beforeInput || previous;
        if (before.value !== body.value) remember(before);
        beforeInput = null;
        previous = snapshot();
        report("format-status");
    });
    function keydown(event) {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return;
        const key = event.key.toLowerCase();
        const style = event.shiftKey ? { s: "strike" }[key] : { b: "bold", i: "italic", u: "underline" }[key];
        const link = key === "k" && !event.shiftKey;
        const saveVisual = key === "s" && !event.shiftKey && view === "visual";
        if (!style && !link && !saveVisual && key !== "z" && key !== "y") return;
        event.preventDefault();
        event.stopPropagation();
        if (style) attempt(() => format(style));
        else if (link) openInsert("link");
        else if (saveVisual) save();
        else restore(key === "y" || event.shiftKey ? "redo" : "undo");
    }
    body.addEventListener("keydown", keydown);
    function transfer(event) {
        const data = event.clipboardData || event.dataTransfer;
        const file = [...(data?.files || [])].find(item => imageTypes.has(item.type));
        if (file) {
            event.preventDefault();
            openInsert("image", file);
        } else if (view === "visual") {
            event.preventDefault();
            const text = data?.getData("text/plain");
            if (text) attempt(() => changeVisual(() => visual.insertText(text)));
        }
    }
    for (const event of ["paste", "drop"]) body.addEventListener(event, transfer);

    function focus() {
        if (view === "visual") visual.focus();
        else body.focus();
    }

    function replaceInsert(markup, { remove = false } = {}) {
        const { kind, range, editing } = pending;
        const block = !remove && (kind === "image" || (kind === "equation" && markup.startsWith("<div ")));
        if (view === "visual") {
            const href = kind === "link" && !remove ? address(fields.href.value) : "";
            const label = fields.label.value.trim();
            changeVisual(() => visual.applyInsert(pending, markup, { block, href, label, remove }));
            return;
        }
        const paragraph = block ? within(body.value, { start: range.start, end: range.start }, paragraphStyle) : null;
        if (!paragraph) {
            replace(range, markup);
            return;
        }
        const { start, end } = paragraph.range;
        const insert = "\n" + markup + "\n";
        if (editing && range.end <= end) {
            const text = body.value.slice(start, range.start) + body.value.slice(range.end, end);
            replace(paragraph.range, text + insert);
        } else {
            replace({ start: end, end }, insert);
        }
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
            replaceInsert(await insertMarkup(fields, pending));
            dialog.close();
        } catch (error) {
            report("insert-error", error.message);
        } finally {
            busy(false);
        }
    });
    byId("remove-insert").addEventListener("click", () => {
        try {
            replaceInsert(pending.kind === "link" ? pending.html : "", { remove: true });
            dialog.close();
        } catch (error) {
            report("insert-error", error.message);
        }
    });
    byId("cancel-insert").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", focus);
    dialog.addEventListener("cancel", event => {
        if (inserting) event.preventDefault();
    });
    fields.latex.addEventListener("input", previewEquation);
    fields.display.addEventListener("change", previewEquation);

    return {
        show,
        setLocked: visual.setLocked,
        reset({ preserveHistory = false } = {}) {
            const sameBody = preserveHistory && previous.value === body.value;
            if (!sameBody) {
                undo.length = 0;
                redo.length = 0;
                visual.setValue(body.value, { force: true });
            }
            show(preserveHistory ? view : "visual");
            historyButtons();
        }
    };
}
