import katex from "katex";

export const IMAGE_FILE = /^[a-f0-9]{64}\.(jpg|png|webp|gif)$/;
export const imageUrl = file => `/assets/img/authoring/${file}`;

export function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[character]));
}

export function safeHref(value) {
    if (typeof value !== "string" || !value || /[\s\\\p{Cc}]/u.test(value)) {
        return "";
    }
    if (value.startsWith("#") || (value.startsWith("/") && !value.startsWith("//"))) {
        return value;
    }
    if (/^(https?:\/\/|mailto:|tel:)/i.test(value)) {
        try {
            return new URL(value).href;
        } catch {
            return "";
        }
    }
    return "";
}

export function mathHtml(latex, displayMode) {
    return katex.renderToString(latex, {
        displayMode,
        output: "mathml",
        trust: false,
        maxExpand: 500,
        maxSize: 12
    });
}
