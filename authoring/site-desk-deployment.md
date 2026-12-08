# Deploy Site Desk

Site Desk opens at [aaronschlossberg.com/admin/](https://www.aaronschlossberg.com/admin/) on ASU’s production Netlify site. The public site still builds with `npm run build` and publishes the `_site` directory. Use the ASU Git repository as Netlify’s deploy source so commits to the production branch trigger a build.

## Enable Google sign-in in Supabase

1. In Google Auth Platform, use a web OAuth client for ASU. Add `https://www.aaronschlossberg.com` to the authorized JavaScript origins and `https://rxikvfjahcmezpbkbcpt.supabase.co/auth/v1/callback` to the authorized redirect URIs.
2. In the [ASU Supabase project's Auth providers](https://supabase.com/dashboard/project/rxikvfjahcmezpbkbcpt/auth/providers), enable Google and enter the Google client ID and client secret.
3. In the project's [Auth URL configuration](https://supabase.com/dashboard/project/rxikvfjahcmezpbkbcpt/auth/url-configuration), add exactly `https://www.aaronschlossberg.com/admin/auth/callback` to Redirect URLs.
4. If the Google app is in Testing, add the intended Google account as a test user.

## Connect Netlify to GitHub

Create a [fine-grained GitHub personal access token](https://github.com/settings/personal-access-tokens/new). Select only `aaronschlossberg/Aaron-Schlossbergs-Universe` and give it repository **Contents** permission at **Read and write**. The account and token must be able to commit to the selected branch under its GitHub rules.

Add these environment variables to the ASU Netlify project under **Project configuration → Environment variables**. Use the **Production** deploy context and **Functions** scope when your plan offers scopes. Mark the GitHub token as secret.

| Netlify variable | Value |
| --- | --- |
| `SITE_DESK_SUPABASE_URL` | `https://rxikvfjahcmezpbkbcpt.supabase.co` |
| `SITE_DESK_SUPABASE_KEY` | The ASU project’s publishable API key. |
| `SITE_DESK_ADMIN_EMAIL` | The exact Google email authorized to edit ASU. |
| `SITE_DESK_GITHUB_TOKEN` | The fine-grained GitHub token. |
| `SITE_DESK_BRANCH` | Optional. Defaults to `main`. Set this to the production branch configured in Netlify. |
| `SITE_DESK_ORIGIN` | Optional. Defaults to `https://www.aaronschlossberg.com`. If the canonical domain changes, update the exact callback URL in Supabase as well. |

Deploy the production branch after changing the settings. Open `/admin/` with the authorized Google account and save a draft to verify sign-in and storage. **Publish** commits the source changes. The commit link in Site Desk confirms that GitHub accepted the change. Netlify’s Deploys screen shows when that commit becomes the public build.

## Editing and publication

- Writings and Info Sprawlings support editing the existing HTML body with formatting shortcuts and a preview. General pages expose the title, search and sharing metadata, and the body when it uses the authoring template.
- A saved draft lives in the private Netlify Blobs store across browsers and deployments. Publishing commits the page, metadata, and affected collection files together. Website content and navigation still come from Git.
- Reordering controls the default view of each collection. Search can still rank results by relevance. Main navigation supports links and one level of dropdowns.
- Unpublishing removes the page and its listing from the next static build. Published children must be handled before unpublishing a parent. Previous versions and source files for formerly published pages remain visible in the public GitHub repository.
- Site Desk uses sessions of up to one hour. If a session expires while editing, open the sign-in link in a new tab and then return to the original editor and save.
- To undo a published change, revert its commit in GitHub. Netlify will rebuild from the revert.
