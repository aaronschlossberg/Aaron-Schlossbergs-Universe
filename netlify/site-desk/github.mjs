import { DeskError } from "./auth.mjs";

const API = "https://api.github.com";
const commitMutation = `
    mutation SiteDeskCommit($input: CreateCommitOnBranchInput!) {
        createCommitOnBranch(input: $input) {
            commit { oid url }
        }
    }
`;

export function github(config) {
    const repo = "/repos/" + config.repository;
    const headers = {
        authorization: "Bearer " + config.githubToken,
        "user-agent": "ASU-Site-Desk",
        "x-github-api-version": "2022-11-28"
    };

    async function request(path, options = {}) {
        return fetch(API + path, {
            ...options,
            headers: { accept: "application/vnd.github+json", ...headers, ...options.headers },
            signal: AbortSignal.timeout(8000)
        });
    }

    async function head() {
        const branch = config.branch.split("/").map(encodeURIComponent).join("/");
        const response = await request(repo + "/git/ref/heads/" + branch);
        if (!response.ok) throw new DeskError("GitHub could not read the publishing branch. Check the Site Desk repository settings.", 502);
        return (await response.json()).object.sha;
    }

    function contentPath(path, oid) {
        return repo + "/contents/" + path.split("/").map(encodeURIComponent).join("/") + "?ref=" + oid;
    }

    async function read(path, oid, { optional = false } = {}) {
        const response = await request(contentPath(path, oid), {
            headers: { accept: "application/vnd.github.raw+json" }
        });
        if (optional && response.status === 404) return null;
        if (!response.ok) throw new DeskError("GitHub could not read " + path + ".", 502);
        return response.text();
    }

    async function exists(path, oid) {
        const response = await request(contentPath(path, oid), { method: "HEAD" });
        if (response.status === 404) return false;
        if (!response.ok) throw new DeskError("GitHub could not verify " + path + ".", 502);
        return true;
    }

    async function list(path, oid) {
        const response = await request(contentPath(path, oid));
        if (response.status === 404) return [];
        if (!response.ok) throw new DeskError("GitHub could not list " + path + ".", 502);
        return (await response.json()).filter(entry => entry.type === "file").map(entry => entry.path);
    }

    async function commit(oid, message, changes) {
        const input = {
            branch: { repositoryNameWithOwner: config.repository, branchName: config.branch },
            expectedHeadOid: oid,
            message: { headline: message },
            fileChanges: {
                additions: [...changes].map(([path, text]) => ({
                    path,
                    contents: Buffer.from(text, "utf8").toString("base64")
                }))
            }
        };
        const response = await request("/graphql", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ query: commitMutation, variables: { input } })
        });
        const result = await response.json();
        const created = result.data?.createCommitOnBranch?.commit;
        if (response.ok && created) return created;
        if (await head() !== oid) {
            throw new DeskError("The publishing branch changed. Reopen the item before publishing again.", 409);
        }
        throw new DeskError("GitHub rejected the commit. Check the token’s Contents permission and the branch rules.", 502);
    }

    return { head, read, list, exists, commit };
}
