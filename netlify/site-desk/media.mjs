import { createHash } from "node:crypto";
import { IMAGE_FILE, imageUrl } from "../../authoring/content-format.mjs";
import { DESK_IMAGE_LIMIT, DESK_IMAGE_TYPES } from "../../authoring/site-desk-body.mjs";
import { DeskError } from "./auth.mjs";

const imageKey = file => "images/" + file;
const signatures = [
    ["jpg", buffer => buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))],
    ["png", buffer => buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
    ["webp", buffer => buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP"],
    ["gif", buffer => ["GIF87a", "GIF89a"].includes(buffer.toString("latin1", 0, 6))]
];

export async function uploadDeskImage(request, store) {
    if (Number(request.headers.get("content-length")) > DESK_IMAGE_LIMIT) {
        throw new DeskError("Choose an image up to 4 MB.", 413);
    }
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > DESK_IMAGE_LIMIT) throw new DeskError("Choose an image up to 4 MB.", 413);
    const buffer = Buffer.from(bytes);
    const extension = signatures.find(([, matches]) => matches(buffer))?.[0];
    if (!extension || request.headers.get("content-type") !== DESK_IMAGE_TYPES[extension]) {
        throw new DeskError("Choose a readable JPG, PNG, WebP, or GIF image.", 415);
    }
    const file = createHash("sha256").update(buffer).digest("hex") + "." + extension;
    await store.set(imageKey(file), bytes, { onlyIfNew: true });
    return { url: imageUrl(file) };
}

export function readDeskImage(store, file) {
    if (!IMAGE_FILE.test(file)) return null;
    return store.get(imageKey(file), { type: "arrayBuffer" });
}

export async function serveDeskImage(store, file, headers) {
    const bytes = await readDeskImage(store, file);
    if (!bytes) throw new DeskError("This draft image was not found.", 404);
    return new Response(bytes, {
        headers: { ...headers, "content-type": DESK_IMAGE_TYPES[file.split(".").pop()] }
    });
}
