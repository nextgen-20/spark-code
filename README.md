# Spark Code

Spark Code is an Electron desktop coding agent. The desktop app, its API backend, and the marketing/download website are separate parts of the project. The Render service configuration targets only `backend/`; the website files and deployment configuration are unchanged.

## Desktop development and packaging

Install the root dependencies with `npm ci`, start development with `npm run dev`, and build the desktop app with `npm run build`. To create a Windows NSIS installer locally, run `npm run dist:win`.

Electron source is in `electron/`, the React renderer is in `src/`, and brand assets are in `assets/brand/`. Electron Builder includes those brand assets and uses `assets/brand/spark-code.ico` for the Windows executable and installer.

## Spark Code API

The independent API service is in `backend/`. See [backend/README.md](backend/README.md) for local startup, environment variables, Render configuration, and endpoint checks. The repository includes `render.yaml` with the backend root directory and auto-deploy disabled; it does not create a Render service or deploy code.

Never commit `backend/.env` or provider credentials. Configure `FREELLM_API_KEY` and `FREELLM_BASE_URL` in the backend host's private environment settings. The desktop stores only the public API URL in its settings or reads `SPARK_CODE_API_URL` from its launch environment.

## Website

The separate marketing/download website is in `website/` and is not part of the backend service. Its files were not changed for this deployment preparation.
