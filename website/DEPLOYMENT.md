# Spark Code website deployment

The website is a static Vite site. It does not need a server at runtime, desktop application, paid service, or API credentials.

## Run locally

From the `website/` folder:

```sh
npm install
npm run dev
```

Vite serves the site at `http://127.0.0.1:4174`.

## Build and preview

```sh
npm run build
npm run preview
```

The production static files are written to `website/dist/`.

## Vercel

The repository-root `vercel.json` directs Vercel to install the website's dependencies, run the website build, and publish `website/dist/`. This keeps the Electron desktop app out of the deployed site even when the Vercel project root is the repository root.

The preferred Vercel project settings are:

- **Root Directory:** `website`
- **Framework Preset:** Vite
- **Build Command:** `npm run build`
- **Output Directory:** `dist`

If the Vercel project keeps the repository root as its Root Directory, `vercel.json` supplies the equivalent build and output paths. Vercel reads `vercel.json` from the project root and uses its `buildCommand` and `outputDirectory` values to override detected settings.

## Cloudflare Pages

Create a Pages project from the Spark Code GitHub repository and use these settings:

- **Root directory:** `website`
- **Framework preset:** Vite
- **Build command:** `npm run build`
- **Build output directory:** `dist`
- **Production branch:** the repository's default branch

Cloudflare Pages will build the site after pushes to the production branch and create preview deployments for other branches or pull requests. The intended Pages hostname is `sparkcode.pages.dev`; no custom domain is configured here.

The `wrangler.jsonc` file records the Pages output directory for Wrangler-based workflows. No SPA fallback is needed: this is a single static HTML page with in-page navigation.

## Configure public links

Edit `site-config.js`:

- `githubUrl`: the public Spark Code repository URL. Leave empty until the actual repository is known.
- `windowsDownloadUrl`: the direct HTTPS URL to a real Windows installer asset in GitHub Releases. Leave empty until an installer is published; the page will keep the download control disabled.
- `windowsVersion` and `windowsArchitecture`: optional release details, only set when verified for that installer.

GitHub links are shown only for a valid `https://github.com/...` URL. The installer URL must use HTTPS. These settings are public page configuration; never put API keys, tokens, or other secrets in this file.

## Releases and updates

Publish the Windows installer as an asset on a GitHub Release, then set `windowsDownloadUrl` to that exact asset URL. The site does not contain or upload desktop binaries. Update the website source and push to the connected repository to trigger a new Pages deployment.

## Current release status

No Windows release artifact or configured GitHub repository URL was present when this setup was prepared. The website therefore does not claim a downloadable installer or link to a guessed repository. Set the two real URLs above before announcing downloads or source access.
