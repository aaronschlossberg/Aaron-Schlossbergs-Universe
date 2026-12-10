import { load } from "cheerio";
import { deskImageFile, equationMarkup } from "../site-desk-body.mjs";

const styleMarks = { "bold-text": "b", "italic-text": "i", "underlined-text": "u" };
const sourceMarks = { b: "bold-text", strong: "bold-text", i: "italic-text", em: "italic-text", u: "underlined-text" };
const commands = {
    bold: "bold", italic: "italic", underline: "underline", strike: "strikeThrough",
    subscript: "subscript", superscript: "superscript",
    bulletList: "insertUnorderedList", orderedList: "insertOrderedList",
    divider: "insertHorizontalRule"
};
export const visualToggles = Object.keys(commands).filter(name => name !== "divider");
const blockTags = { paragraph: "p", h2: "h2", h3: "h3", h4: "h4", blockquote: "blockquote", codeBlock: "pre" };
const textBlocks = "p, h1, h2, h3, h4, h5, h6, pre, blockquote";
const inactiveTags = "script, style, iframe, embed, object, form, input, button, select, textarea, base, meta, link, template, svg, noscript";
const hiddenAttributes = /^(?:on.*|style|contenteditable|srcdoc|autofocus|autoplay|ping|accesskey|tabindex|formaction|usemap)$/i;
const urlAttributes = /^(?:href|src|poster|action|xlink:href)$/i;
const executableUrl = /^(?:javascript|vbscript|data):/i;
const atomAttribute = "data-editor-object";
const attrsAttribute = "data-editor-attributes";

// Parse and restore off-screen markup as text before the browser sees it. The
// sandbox is an additional boundary around the resulting editing document.
function createProjection(mediaApi) {
    const originals = new Map();
    let nextKey = 0;

    function keep(element, name, original) {
        const key = String(++nextKey);
        originals.set(key, original);
        element.attr(name, key);
    }

    function styleForEditing(element) {
        if (!element.is("span")) return;
        const styles = Object.entries(styleMarks).filter(([name]) => element.hasClass(name));
        if (!styles.length) return;
        for (const [name, tag] of styles) {
            element.wrapInner("<" + tag + "></" + tag + ">").removeClass(name);
        }
        if (!element.attr("class")) element.removeAttr("class");
        if (!Object.keys(element.get(0).attribs).length) element.replaceWith(element.contents());
    }

    function display(html) {
        const $ = load(html, {}, false);
        for (const node of $("*").toArray()) {
            const element = $(node).removeAttr(atomAttribute).removeAttr(attrsAttribute);
            if (element.is(inactiveTags)) {
                const box = $('<span class="visual-object" contenteditable="false"></span>');
                box.text(node.name === "iframe" ? "Embedded media" : node.name + " · Edit in HTML");
                keep(box, atomAttribute, $.html(node));
                element.replaceWith(box);
                continue;
            }
            const equation = element.is("span[data-site-desk-latex], div[data-site-desk-latex]");
            const fixed = equation || element.is("math, sup[data-site-desk-footnote], section[data-site-desk-notes], li[data-site-desk-note-entry]");
            if (fixed) {
                keep(element, atomAttribute, $.html(node));
            }
            const attributes = Object.entries(node.attribs).filter(([name, value]) =>
                hiddenAttributes.test(name) || (urlAttributes.test(name) && executableUrl.test(value.replace(/[\u0000-\u0020]/g, ""))));
            const src = element.attr("src");
            const file = element.is("img[data-site-desk-image]") && deskImageFile(src);
            if (file) attributes.push(["src", src]);
            if (attributes.length) {
                keep(element, attrsAttribute, attributes);
                for (const [name] of attributes) element.removeAttr(name);
            }
            if (file) element.attr("src", mediaApi + "&file=" + encodeURIComponent(file));
            if (fixed) element.attr("contenteditable", "false");
            if (equation) {
                const latex = element.attr("data-site-desk-latex");
                try {
                    element.html(equationMarkup(latex, node.name === "div"));
                } catch {
                    element.text(latex);
                }
            } else if (element.is("sup[data-site-desk-footnote]")) {
                element.attr("title", element.attr("data-site-desk-footnote"));
            } else {
                styleForEditing(element);
            }
        }
        return $.html();
    }

    function serialize(html) {
        const $ = load(html, {}, false);
        for (const node of $("*").toArray()) {
            const element = $(node);
            const original = originals.get(element.attr(atomAttribute));
            if (typeof original === "string") {
                element.replaceWith(original);
                continue;
            }
            const attributes = originals.get(element.attr(attrsAttribute)) || [];
            element.removeAttr(atomAttribute).removeAttr(attrsAttribute).removeAttr("contenteditable").removeAttr("style");
            for (const [name, value] of attributes) element.attr(name, value);
            const className = sourceMarks[node.name];
            if (className) {
                node.name = "span";
                element.addClass(className);
            } else if (node.name === "span" && !Object.keys(node.attribs).length) {
                element.replaceWith(element.contents());
            }
        }
        return $.html();
    }

    function setLink(element, href) {
        const key = element.getAttribute(attrsAttribute);
        const attributes = originals.get(key);
        if (attributes) {
            originals.set(key, attributes.filter(([name]) => name !== "href"));
        }
        element.setAttribute("href", href);
    }

    function imageSource(element) {
        return originals.get(element.getAttribute(attrsAttribute))?.find(([name]) => name === "src")?.[1];
    }

    return { display, serialize, setLink, imageSource };
}

function closestElement(node, selector) {
    return (node?.nodeType === 1 ? node : node?.parentElement)?.closest(selector);
}

export function createVisualBody(frame, { mediaApi, events, updateControls, unavailable }) {
    let root;
    let document;
    let projection;
    let selectedRange;
    let initialSource = "";
    let initialMarkup = "";
    let sourceValue = "";
    let selectionToRestore;
    let locked = false;

    function contains(range) {
        return range && root.contains(range.startContainer) && root.contains(range.endContainer);
    }

    function currentRange() {
        const selection = document.getSelection();
        const range = selection.rangeCount && selection.getRangeAt(0);
        if (contains(range)) return range.cloneRange();
        if (contains(selectedRange)) return selectedRange.cloneRange();
        const end = document.createRange();
        end.selectNodeContents(root);
        end.collapse(false);
        return end;
    }

    function select(range, focus = false) {
        if (focus) root.focus({ preventScroll: true });
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        selectedRange = range.cloneRange();
    }

    function position(node, offset) {
        const path = [];
        while (node !== root) {
            const parent = node.parentNode;
            path.unshift([...parent.childNodes].indexOf(node));
            node = parent;
        }
        return { path, offset };
    }

    function bookmark() {
        if (!root) return null;
        const range = currentRange();
        return [position(range.startContainer, range.startOffset), position(range.endContainer, range.endOffset)];
    }

    function restoreBookmark(saved) {
        if (!saved) return;
        function boundary({ path, offset }) {
            let node = root;
            for (const index of path) {
                if (!node.childNodes[index]) break;
                node = node.childNodes[index];
            }
            return [node, Math.min(offset, node.nodeType === 3 ? node.length : node.childNodes.length)];
        }
        const range = document.createRange();
        range.setStart(...boundary(saved[0]));
        range.setEnd(...boundary(saved[1]));
        select(range);
    }

    function render() {
        if (!root) return;
        projection = createProjection(mediaApi);
        root.innerHTML = sourceValue.trim() ? projection.display(sourceValue) : "<p><br></p>";
        initialSource = sourceValue;
        initialMarkup = projection.serialize(root.innerHTML);
        selectedRange = null;
        restoreBookmark(selectionToRestore);
        selectionToRestore = null;
    }

    function connect() {
        const loaded = frame.contentDocument;
        if (root && document === loaded) return;
        document = loaded;
        root = loaded?.getElementById("visual-body");
        if (!root) {
            unavailable();
            return;
        }
        root.contentEditable = String(!locked);
        document.execCommand("defaultParagraphSeparator", false, "p");
        document.execCommand("styleWithCSS", false, false);
        for (const [name, handler] of Object.entries(events)) root.addEventListener(name, handler);
        root.addEventListener("error", ({ target }) => {
            if (!target.matches("img[data-site-desk-image]")) return;
            const src = projection.imageSource(target);
            if (src && target.getAttribute("src") !== src) target.setAttribute("src", src);
        }, true);
        for (const name of ["click", "auxclick", "dragstart"]) {
            root.addEventListener(name, event => {
                if (event.target.closest("a, img")) event.preventDefault();
            });
        }
        document.addEventListener("selectionchange", () => {
            const selection = document.getSelection();
            const range = selection.rangeCount && selection.getRangeAt(0);
            if (contains(range)) selectedRange = range.cloneRange();
            updateControls();
        });
        render();
    }

    frame.addEventListener("load", connect);
    if (frame.contentDocument?.getElementById("visual-body")) queueMicrotask(connect);

    function command(name, value) {
        if (!root) return;
        select(currentRange(), true);
        document.execCommand(name, false, value);
    }

    function retag(element, tag) {
        const { startContainer, startOffset, endContainer, endOffset } = currentRange();
        const replacement = document.createElement(tag);
        for (const { name, value } of element.attributes) {
            if (name !== "style") replacement.setAttribute(name, value);
        }
        replacement.append(...element.childNodes);
        element.replaceWith(replacement);
        const range = document.createRange();
        range.setStart(startContainer === element ? replacement : startContainer, startOffset);
        range.setEnd(endContainer === element ? replacement : endContainer, endOffset);
        select(range, true);
    }

    function formatList(kind) {
        const tag = kind === "bulletList" ? "ul" : "ol";
        const range = currentRange();
        const list = closestElement(range.startContainer, "ul, ol");
        if (list && list.contains(range.endContainer) && list.localName !== tag) {
            retag(list, tag);
            return;
        }
        command(commands[kind]);
        // Some browsers keep the old paragraph or heading around a new list
        // when it carries an ID or class. A div preserves those attributes.
        const edited = currentRange();
        const invalid = root.querySelectorAll(":is(p, h1, h2, h3, h4, h5, h6, pre) > :is(ul, ol)");
        const wrappers = new Set([...invalid].filter(child => edited.intersectsNode(child)).map(child => child.parentElement));
        for (const wrapper of wrappers) retag(wrapper, "div");
    }

    function format(kind) {
        if (!root) return;
        if (kind === "bulletList" || kind === "orderedList") {
            formatList(kind);
            return;
        }
        if (commands[kind]) {
            command(commands[kind]);
            return;
        }
        const range = currentRange();
        const previous = closestElement(range.startContainer, textBlocks);
        const attributes = previous?.contains(range.endContainer) ? [...previous.attributes] : [];
        command("formatBlock", blockTags[kind]);
        if (attributes.length && !root.contains(previous)) {
            const next = closestElement(currentRange().startContainer, textBlocks);
            for (const { name, value } of attributes) {
                if (next && name !== "style" && !next.hasAttribute(name)) next.setAttribute(name, value);
            }
        }
    }

    function insertion(selector, { file, node, after }) {
        if (!root) return null;
        const range = currentRange();
        const match = !file && (node || closestElement(range.startContainer, selector));
        const existing = match && root.contains(match) && (node || match.contains(range.endContainer)) ? match : null;
        if (existing) range.selectNode(existing);
        const selected = document.createElement("template");
        selected.content.append(range.cloneContents());
        if (!existing && after) range.collapse(false);
        return {
            range, element: existing,
            html: projection.serialize(existing ? existing.innerHTML : selected.innerHTML),
            markup: existing ? projection.serialize(existing.outerHTML) : ""
        };
    }

    function applyInsert(pending, html, { block = false, href, label, remove = false } = {}) {
        const { range, element, kind } = pending;
        if (!contains(range)) throw new Error("Select the text or insertion point again.");
        select(range, true);
        if (kind === "link") {
            if (element) {
                if (remove) element.replaceWith(...element.childNodes);
                else {
                    projection.setLink(element, href);
                    if (label && label !== pending.label) element.textContent = label;
                }
                return;
            }
            if (label === pending.label && !range.collapsed) {
                document.execCommand("createLink", false, href);
                return;
            }
        }
        const container = block && closestElement(range.startContainer, "p, h1, h2, h3, h4, h5, h6, pre");
        const listOrTable = block && !element && !container && closestElement(range.startContainer, "ul, ol, table");
        const anchor = container || listOrTable;
        if (anchor && root.contains(anchor)) {
            if (element) element.remove();
            range.setStartAfter(anchor);
            range.collapse(true);
        }
        const template = document.createElement("template");
        template.innerHTML = projection.display(html);
        const fragment = template.content;
        const last = fragment.lastChild;
        range.deleteContents();
        if (last) {
            range.insertNode(fragment);
            range.setStartAfter(last);
        }
        range.collapse(true);
        select(range);
    }

    return {
        setValue(value, { force = false, selection = null } = {}) {
            if (!force && value === sourceValue) return;
            sourceValue = value;
            selectionToRestore = selection;
            render();
        },
        value() {
            if (root) {
                const html = projection.serialize(root.innerHTML);
                sourceValue = html === initialMarkup ? initialSource : html;
            }
            return sourceValue;
        },
        bookmark,
        focus() { if (root) select(currentRange(), true); },
        setLocked(value) {
            locked = value;
            if (root) root.contentEditable = String(!locked);
        },
        isActive(kind) { return Boolean(root && document.queryCommandState(commands[kind])); },
        insertText(text) { command("insertText", text); },
        format,
        insertion,
        applyInsert
    };
}
