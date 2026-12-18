export const journalPath = "authoring/journal.json";
export function validateJournal(rows) {
    const ids = new Set();
    if (!Array.isArray(rows)) throw Error("Expected a list of updates.");
    for (const row of rows) {
        const {id,date,type,published} = row;
        if (typeof id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) || id.length > 90 || ids.has(id))
            throw Error("Use a unique number or lowercase slug with optional hyphens.");
        ids.add(id);
        const day = date?.length === 7 ? date + "-01" : date;
        if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day)
            throw Error("Enter a real date as YYYY-MM or YYYY-MM-DD.");
        if (type !== "Development" || typeof published !== "boolean") throw Error("Invalid status or category.");
        for (const key of ["title","summary","area"]) {
            if (typeof row[key] !== "string" || !row[key].trim()) throw Error("Missing " + key);
        }
        for (const [key,value] of Object.entries(row)) {
            if (key !== "published" && (typeof value !== "string" || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))) throw Error("Invalid " + key);
        }
        for (const key of ["link","instagram","facebook","linkedin","image","after"]) {
            const url = row[key];
            if (url && url !== "/" && (!/^(\/[^/]|https:\/\/)/.test(url) || /[\s\\]/.test(url) || new URL(url,"https://www.aaronschlossberg.com").protocol !== "https:"))
                throw Error("Use an HTTPS or site-relative path for " + key);
        }
        if (row.after && !row.image) throw Error("Add a before image first.");
        if (row.image && !row.alt?.trim()) throw Error("Describe the screenshot.");
    }
    return rows;
}
