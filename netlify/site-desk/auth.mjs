import { createHash, randomBytes } from "node:crypto";

const VERIFIER = "__Host-asu-desk-pkce";
const TOKEN = "__Host-asu-desk-session";
const ADMIN = "/admin/";
const CALLBACK = "/admin/auth/callback";
const COOKIE_FLAGS = "Path=/; Secure; HttpOnly; SameSite=Lax";

export class DeskError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

export function configuration(env) {
    return {
        origin: env.SITE_DESK_ORIGIN || "https://www.aaronschlossberg.com",
        supabase: (env.SITE_DESK_SUPABASE_URL || "").replace(/\/$/, ""),
        key: env.SITE_DESK_SUPABASE_KEY || "",
        adminEmail: (env.SITE_DESK_ADMIN_EMAIL || "").trim().toLowerCase(),
        githubToken: env.SITE_DESK_GITHUB_TOKEN || "",
        repository: "aaronschlossberg/Aaron-Schlossbergs-Universe",
        branch: env.SITE_DESK_BRANCH || "main"
    };
}

export function isConfigured(config) {
    return /^https:\/\/[a-z0-9.-]+$/i.test(config.origin)
        && /^https:\/\/[a-z0-9.-]+$/i.test(config.supabase)
        && Boolean(config.key && config.adminEmail && config.githubToken);
}

function cookie(request, name) {
    const prefix = name + "=";
    return request.headers.get("cookie")?.split(/;\s*/).find(value => value.startsWith(prefix))?.slice(prefix.length);
}

function setCookie(name, value, age) {
    return name + "=" + value + "; Max-Age=" + age + "; " + COOKIE_FLAGS;
}

function redirect(location, cookies = []) {
    const headers = new Headers({
        location,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer"
    });
    for (const value of cookies) headers.append("set-cookie", value);
    return new Response(null, { status: 303, headers });
}

function authRequest(config, path, options = {}) {
    return fetch(config.supabase + "/auth/v1/" + path, {
        ...options,
        headers: { apikey: config.key, ...options.headers },
        signal: AbortSignal.timeout(8000)
    });
}

async function approvedUser(config, token) {
    if (!token || !/^[A-Za-z0-9._-]+$/.test(token)) {
        throw new DeskError("Sign in with Google to open Site Desk.", 401);
    }
    const response = await authRequest(config, "user", {
        headers: { authorization: "Bearer " + token }
    });
    if (response.status === 401 || response.status === 403) {
        throw new DeskError("Your sign-in expired. Open Site Desk in a new tab and sign in again, then return to your edits.", 401);
    }
    if (!response.ok) throw new DeskError("Sign-in verification is temporarily unavailable.", 502);

    const user = await response.json();
    const email = user.email?.toLowerCase();
    const google = user.identities?.find(identity => identity.provider === "google"
        && identity.identity_data?.email?.toLowerCase() === email
        && identity.identity_data?.email_verified === true);
    if (!user.email_confirmed_at || !google || email !== config.adminEmail) {
        throw new DeskError("This Google account does not have access to Site Desk.", 403);
    }
    return { email };
}

export function sessionToken(request) {
    return cookie(request, TOKEN);
}

export function requireAdmin(request, config) {
    return approvedUser(config, sessionToken(request));
}

export function requireSameOrigin(request, config) {
    if (request.headers.get("origin") !== config.origin) {
        throw new DeskError("Open Site Desk on its configured site address.", 403);
    }
}

export function startSignIn(request, config) {
    requireSameOrigin(request, config);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const url = new URL(config.supabase + "/auth/v1/authorize");
    url.search = new URLSearchParams({
        provider: "google",
        redirect_to: config.origin + CALLBACK,
        code_challenge: challenge,
        code_challenge_method: "s256",
        prompt: "select_account"
    });
    return redirect(url.href, [setCookie(VERIFIER, verifier, 600)]);
}

export async function finishSignIn(request, config) {
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const verifier = cookie(request, VERIFIER);
    const cookies = [setCookie(VERIFIER, "", 0)];
    try {
        if (!code || !verifier) throw new DeskError("Sign-in link expired.", 401);
        const exchange = await authRequest(config, "token?grant_type=pkce", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ auth_code: code, code_verifier: verifier })
        });
        if (!exchange.ok) throw new DeskError("Sign-in could not be completed.", 401);
        const { access_token: token, expires_in: expiresIn } = await exchange.json();
        await approvedUser(config, token);
        cookies.push(setCookie(TOKEN, token, Math.min(Number(expiresIn) || 3600, 3600)));
        return redirect(ADMIN, cookies);
    } catch (error) {
        const result = error.status === 403 ? "denied" : "expired";
        return redirect(ADMIN + "?sign-in=" + result, cookies);
    }
}

export function signOut(request, config) {
    requireSameOrigin(request, config);
    return redirect(ADMIN, [setCookie(TOKEN, "", 0), setCookie(VERIFIER, "", 0)]);
}
