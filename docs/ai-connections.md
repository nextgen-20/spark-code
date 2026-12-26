# AI connections: Local, Shared and Own key

Spark Code has one chat, agent, diff, terminal and preview experience and three interchangeable connections. Pick one in **Settings > Models & API Keys**. The choice is saved and takes effect immediately, with no restart. The active mode is shown in the model picker and the status bar.

| Mode | Where requests go | Credentials |
|---|---|---|
| Local (FreeLLM) | `http://127.0.0.1:31415/v1` by default (configurable) | optional key, stored with OS safeStorage |
| Shared AI | The Spark Code hosted backend (guest or signed-in) | provider keys exist only on the backend |
| Own key | Gemini / Groq / OpenAI / OpenRouter / custom, using your key | OS safeStorage |

Rules: requests follow the active mode only. A model that belongs to another mode is refused with an error. There is no silent switching and no cross-provider fallback. Model lists are never mixed. SPARQ is a reserved, unavailable provider.

## Windows 11
**Local:** start FreeLLM (it listens on 127.0.0.1:31415). In Spark Code choose Local, press Test connection. Models appear only when the server answers `/v1/models`. Add an API key only if the server requires one.
**Shared:** choose Shared AI. Models appear only if the backend has a provider key configured (GEMINI_API_KEY, NVIDIA_NIM_API_KEY or GROQ_API_KEY on the server).

## Tests
`npm test` builds the main process and runs `tests/*.test.cjs`.
- `[unit]` routing tests use stubs. They prove routing rules only.
- `[mock]` tests talk to in-process fake servers. They prove protocol handling, not model quality.
- `[REAL ...]` tests are skipped unless `SPARK_REAL_BACKEND_URL` or `FREELLM_TEST_URL` is set (optional `FREELLM_TEST_KEY`).
