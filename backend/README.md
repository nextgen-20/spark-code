# Spark Code API

This service keeps the FreeLLM credential on the server and exposes an OpenAI-compatible subset for the desktop app. It is separate from the marketing website and is not included in the Electron installer.

## Required deployment environment

Use Node.js 20 or later. Configure these in the backend host's **private runtime environment settings** (the service reads them from `process.env`; see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. **Without it `/health`, `/auth/guest` and `/v1/models` all return 503.** |
| `GUEST_TOKEN_SECRET` | Random secret (32+ characters) used to sign guest sessions. |
| `GEMINI_API_KEY`, `NVIDIA_NIM_API_KEY`, `GROQ_API_KEY` | Provider keys. Set at least one; a provider with no key reports `not_configured` and contributes no models. `NVIDIA_NIM_BASE_URL` is optional. |

The earlier `FREELLM_API_KEY` / `FREELLM_BASE_URL` variables are **not read by this service**. FreeLLM is supported in the desktop as a personal/local provider (Settings, default `http://127.0.0.1:31415/v1`), not as a shared-backend provider.

The service never sends provider keys to the desktop. For local development only, copy `backend/.env.example` to `backend/.env`; the root `.gitignore` excludes that real-value file.

Set `NODE_ENV=production` on the production host. Let the host provide `PORT` when required; otherwise the service listens on port `8787`.

The shared backend returns complete (non-streamed) chat responses. The desktop requests streaming only for plain chat without tools and falls back to a normal response when the server does not stream.

## Start commands

From the `backend/` directory, run `npm start` for local development. The production start command is also `npm start`, with `NODE_ENV=production`, the required FreeLLM variables and the host-provided `PORT` set in the service environment. The service binds to `0.0.0.0` for container/host networking. Production HTTPS must be terminated by the deployment platform or its trusted reverse proxy.

The health route is `/health`. OpenAI-compatible model and chat routes are `/v1/models` and `/v1/chat/completions`.

Fallback candidates are taken only from the live `/v1/models` result and attempted in order from the desktop's locally saved priority list. The desktop stores a user-selected fallback priority list and limits attempts through a configurable setting (default 2; maximum 5). Only temporary availability, timeout, quota/rate-limit, unavailable-model and upstream server failures are retryable; malformed requests and authentication failures are not.

Set the desktop's public service address to a root HTTPS URL such as `https://<your-api-host>` (no real host is supplied in this repository). For local development use `http://localhost:8787`. The desktop accepts HTTP only for localhost; other hosts must use HTTPS. This public URL is not a secret and is configured in the desktop Settings or with `SPARK_CODE_API_URL` in its launch environment.

## Deploy

Deploy this directory as a Node.js 20 service with HTTPS termination. Configure `FREELLM_API_KEY`, `FREELLM_BASE_URL`, and the optional rate, token, body-size, concurrency and timeout limits in the hosting platform's private environment settings. `TRUST_PROXY=1` makes rate limiting use a valid `CF-Connecting-IP` address supplied by Render's Cloudflare ingress; otherwise the service uses the socket peer address. Do not substitute the caller-controlled leftmost `X-Forwarded-For` value. Configure the desktop's public API URL as `SPARK_CODE_API_URL` in the environment used to launch Spark Code, or enter that public URL in Settings. The desktop stores only that public URL and a model ID.

The API enforces limits per source address and per app session, clamps output token limits, limits body size and concurrency, and does not log request bodies, upstream errors or credentials. The Electron main process makes requests, so browser CORS access is unnecessary; model and chat requests carrying a browser `Origin` are rejected. The data-free `/health` route is exempt so status checks can still work. Use platform-level firewall/abuse controls as well.

Optional production controls (defaults are shown in `backend/.env.example`) are `FREE_REQUESTS_PER_MINUTE`, `MAX_REQUEST_TOKENS`, `MAX_CONCURRENT_REQUESTS`, `MAX_REQUEST_BYTES`, and `UPSTREAM_TIMEOUT_MS`. Leave `TRUST_PROXY` unset/false unless the service is behind a trusted proxy that overwrites `CF-Connecting-IP`; only then set `TRUST_PROXY=1` so per-address limits use the validated client address. The process-local limits reset on restart, so production hosts should also apply their own abuse controls.

To rotate credentials, replace `FREELLM_API_KEY` in the hosting environment and restart/redeploy the API service. Existing desktop installations use the new key on their next request. Change the provider URL the same way with `FREELLM_BASE_URL`.

## Deploy as a Render Web Service

1. Push this project to the GitHub repository you intend to use. Do not commit `backend/.env`, API keys, OAuth tokens, certificates, or local credential files.
2. In Render, choose **New → Blueprint** and connect that GitHub repository to import the root `render.yaml`, or create a **New → Web Service** from the repository and enter the settings below.
3. Use these service settings:

   | Setting | Value |
   | --- | --- |
   | Root Directory | `backend` |
   | Runtime | `Node` |
   | Build Command | `npm ci` |
   | Start Command | `npm start` |
   | Health Check Path | `/health` |

   The root `render.yaml` configures the same values and sets `autoDeployTrigger: off`, so later GitHub commits do not automatically redeploy this service.

4. In the Render service's private environment settings, set `FREELLM_API_KEY` and `FREELLM_BASE_URL`; keep `NODE_ENV=production`. The Blueprint marks the credentials `sync: false`, so Render prompts for them when importing it and does not put their values in YAML. `PORT` is assigned by Render. The Blueprint enables `TRUST_PROXY=1` for Render's trusted ingress and declares the current bounded rate, token, body, concurrency and timeout defaults.
5. Create the service only when you are ready to deploy. Render's public HTTPS address is assigned after creation; it follows the format `https://<render-service-name>.onrender.com`. No real service name or production hostname is specified here.
6. Set Spark Code's **Settings → Models & API Keys → Spark Code API URL** to that root HTTPS address. Alternatively, set the public, non-secret `SPARK_CODE_API_URL` in the environment that launches the desktop. Do not put the FreeLLM key in the desktop environment.

### Check the deployment

After the service is deployed and its required private environment variables are set, check the health route at `https://<render-service-name>.onrender.com/health`. To check the model route, request `https://<render-service-name>.onrender.com/v1/models`; the response lists the models currently returned by FreeLLM. The desktop API is public and currently has no client login, so keep the configured rate limits and Render/platform-level abuse protections enabled.

To exercise chat, use a real model ID returned by `/v1/models` and send a request without any provider credential:

```sh
curl --fail-with-body 'https://<render-service-name>.onrender.com/v1/chat/completions' \
  -H 'Content-Type: application/json' \
  --data '{"model":"<model-id-from-v1-models>","messages":[{"role":"user","content":"Reply with OK."}]}'
```

The `FREELLM_API_KEY` is attached by the backend to its upstream request and is not part of either desktop request. Do not test by putting the key in a URL, command argument, chat prompt, or renderer console.


## GitHub

For the desktop GitHub device sign-in flow, set the public OAuth App client ID as `SPARK_GITHUB_CLIENT_ID` in the environment that launches Spark Code. No OAuth client secret is used. The current desktop integration lists public repositories, lists branches and can clone a selected repository. GitHub tokens are encrypted through Electron safeStorage and are not returned to the renderer. Disconnecting removes the local token; revoke the OAuth app authorization from GitHub settings to revoke it remotely.
