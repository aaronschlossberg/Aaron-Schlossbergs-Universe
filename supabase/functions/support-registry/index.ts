const DEFAULT_ALLOWED_ORIGINS = new Set([
    "https://www.aaronschlossberg.com",
    "https://aaronschlossberg.com"
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KNOWN_ERRORS = new Set([
    "ITEM_NOT_FOUND",
    "ITEM_UNAVAILABLE",
    "RATE_LIMITED",
    "TOO_MANY_ACTIVE",
    "CLAIM_NOT_FOUND",
    "CLAIM_EXPIRED",
    "INVALID_ACTION",
    "TOO_MANY_TOKENS",
    "INVALID_FINGERPRINT"
]);

type JsonRecord = Record<string, unknown>;

class ApiError extends Error {
    status: number;
    code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

function configuredOrigins(): Set<string> {
    const allowed = new Set(DEFAULT_ALLOWED_ORIGINS);
    const configured = Deno.env.get("SUPPORT_ALLOWED_ORIGINS") || "";

    for (const origin of configured.split(",")) {
        const normalized = origin.trim().replace(/\/$/, "");
        if (normalized) allowed.add(normalized);
    }

    return allowed;
}

function isAllowedOrigin(origin: string | null): boolean {
    if (!origin) return true;
    if (configuredOrigins().has(origin)) return true;

    try {
        const url = new URL(origin);
        return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    } catch {
        return false;
    }
}

function responseHeaders(origin: string | null): HeadersInit {
    const headers: Record<string, string> = {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Vary": "Origin"
    };

    if (origin && isAllowedOrigin(origin)) {
        headers["Access-Control-Allow-Origin"] = origin;
        headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        headers["Access-Control-Allow-Headers"] = "content-type";
        headers["Access-Control-Max-Age"] = "86400";
    }

    return headers;
}

function jsonResponse(
    body: JsonRecord,
    status: number,
    origin: string | null
): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: responseHeaders(origin)
    });
}

function serviceKey(): string {
    const modernKeys = Deno.env.get("SUPABASE_SECRET_KEYS");

    if (modernKeys) {
        try {
            const parsed = JSON.parse(modernKeys) as Record<string, unknown>;
            const preferred = [parsed.default, parsed.service_role, parsed.secret]
                .find(value => typeof value === "string" && value.length > 0);

            if (typeof preferred === "string") return preferred;

            const firstSecret = Object.values(parsed).find(
                value => typeof value === "string" && value.startsWith("sb_secret_")
            );
            if (typeof firstSecret === "string") return firstSecret;
        } catch {
            // Fall through to the legacy service-role key when necessary.
        }
    }

    const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (legacyKey) return legacyKey;

    throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "The gift list is not configured yet.");
}

function supabaseUrl(): string {
    const value = Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "");
    if (!value) {
        throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "The gift list is not configured yet.");
    }
    return value;
}

async function callRpc(name: string, params: JsonRecord = {}): Promise<unknown> {
    const key = serviceKey();
    const headers: Record<string, string> = {
        "apikey": key,
        "Content-Type": "application/json",
        "Accept": "application/json"
    };

    // Legacy JWT service-role keys require Authorization. New sb_secret_ keys
    // must be supplied as apikey values and must not be used as bearer tokens.
    if (!key.startsWith("sb_secret_")) {
        headers.Authorization = `Bearer ${key}`;
    }

    const response = await fetch(`${supabaseUrl()}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers,
        body: JSON.stringify(params)
    });
    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
        const databaseMessage = typeof payload?.message === "string" ? payload.message : "";
        const code = KNOWN_ERRORS.has(databaseMessage) ? databaseMessage : "REGISTRY_ERROR";
        throw errorForCode(code);
    }

    return payload;
}

function errorForCode(code: string): ApiError {
    const errors: Record<string, [number, string]> = {
        ITEM_NOT_FOUND: [404, "That gift is no longer available."],
        ITEM_UNAVAILABLE: [409, "Someone else has already reserved that gift."],
        RATE_LIMITED: [429, "Please wait before reserving another gift."],
        TOO_MANY_ACTIVE: [429, "Please finish or release an existing reservation first."],
        CLAIM_NOT_FOUND: [404, "That reservation could not be found."],
        CLAIM_EXPIRED: [409, "That reservation has expired."],
        INVALID_ACTION: [400, "That reservation action is not valid."],
        TOO_MANY_TOKENS: [400, "Too many reservations were requested."],
        INVALID_FINGERPRINT: [400, "The reservation could not be created."],
        REGISTRY_ERROR: [503, "The gift list is temporarily unavailable."]
    };
    const [status, message] = errors[code] || errors.REGISTRY_ERROR;

    return new ApiError(status, code, message);
}

async function fingerprint(request: Request): Promise<string> {
    const pepper = Deno.env.get("SUPPORT_REGISTRY_PEPPER");
    if (!pepper || pepper.length < 32) {
        throw new ApiError(503, "SERVICE_NOT_CONFIGURED", "The gift list is not configured yet.");
    }

    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const address = forwarded ||
        request.headers.get("cf-connecting-ip") ||
        request.headers.get("x-real-ip") ||
        "unknown";
    const agent = (request.headers.get("user-agent") || "unknown").slice(0, 500);
    const bytes = new TextEncoder().encode(`support-v1\n${pepper}\n${address}\n${agent}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);

    return Array.from(new Uint8Array(digest))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

async function parseBody(request: Request): Promise<JsonRecord> {
    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > 16_384) {
        throw new ApiError(413, "REQUEST_TOO_LARGE", "That request is too large.");
    }

    try {
        const value = await request.json();
        if (!value || Array.isArray(value) || typeof value !== "object") throw new Error();
        return value as JsonRecord;
    } catch {
        throw new ApiError(400, "INVALID_JSON", "The request body must be valid JSON.");
    }
}

async function handlePost(request: Request): Promise<JsonRecord> {
    const body = await parseBody(request);

    if (body.action === "reserve") {
        if (typeof body.itemId !== "string" || !UUID_PATTERN.test(body.itemId)) {
            throw new ApiError(400, "INVALID_ITEM", "A valid gift is required.");
        }

        const claim = await callRpc("support_reserve_item_internal", {
            p_item_id: body.itemId,
            p_fingerprint: await fingerprint(request)
        });
        return { claim };
    }

    if (body.action === "claims") {
        if (!Array.isArray(body.tokens) || body.tokens.length > 20 ||
            body.tokens.some(token => typeof token !== "string" || !UUID_PATTERN.test(token))) {
            throw new ApiError(400, "INVALID_TOKENS", "Valid reservation codes are required.");
        }

        const claims = await callRpc("support_get_claims_internal", {
            p_tokens: [...new Set(body.tokens)]
        });
        return { claims };
    }

    if (body.action === "update") {
        if (typeof body.token !== "string" || !UUID_PATTERN.test(body.token)) {
            throw new ApiError(400, "INVALID_TOKEN", "A valid reservation code is required.");
        }
        if (!["purchased", "released"].includes(String(body.status))) {
            throw new ApiError(400, "INVALID_ACTION", "That reservation action is not valid.");
        }

        const claim = await callRpc("support_update_claim_internal", {
            p_token: body.token,
            p_status: body.status
        }) as JsonRecord;

        if (claim?.expired === true) throw errorForCode("CLAIM_EXPIRED");
        return { claim };
    }

    throw new ApiError(400, "INVALID_ACTION", "That gift-list action is not valid.");
}

Deno.serve(async request => {
    const origin = request.headers.get("origin");

    if (!isAllowedOrigin(origin)) {
        return jsonResponse(
            { error: { code: "ORIGIN_NOT_ALLOWED", message: "This website is not allowed to use the gift list." } },
            403,
            null
        );
    }

    if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: responseHeaders(origin) });
    }

    try {
        if (request.method === "GET") {
            const items = await callRpc("support_get_items_internal");
            return jsonResponse({ items }, 200, origin);
        }

        if (request.method === "POST") {
            return jsonResponse(await handlePost(request), 200, origin);
        }

        throw new ApiError(405, "METHOD_NOT_ALLOWED", "That request method is not supported.");
    } catch (error) {
        const known = error instanceof ApiError
            ? error
            : new ApiError(503, "REGISTRY_ERROR", "The gift list is temporarily unavailable.");

        if (!(error instanceof ApiError)) {
            console.error("Support registry request failed without exposing visitor data.");
        }

        return jsonResponse(
            { error: { code: known.code, message: known.message } },
            known.status,
            origin
        );
    }
});
