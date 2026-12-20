# Sparrow — project review and Antigravity handoff

This document describes the current project so another agent or developer can continue work without rediscovering the setup. It is a snapshot of the code, not a claim that every planned production feature is implemented.

## Project at a glance

Sparrow is a single-page React chatbot with a dual-provider Node.js API supporting both a **local Magnitude LLM** (OpenAI-compatible HTTP endpoint) and **Google Gemini** (`gemini-3.5-flash-lite` by default). The interface includes a welcome screen, prompt suggestions, responsive sidebar, local conversation history, a message composer, and an interactive provider switcher with live status checks. Conversations and the optional provider override are stored in the browser's `localStorage`; there is no user account or server-side database.

**Current state:** The app builds, passes lint (with only the 3 pre-existing warnings in unused `src/components/UseRef.jsx`), and both `/api/providers` and `/api/chat` have been smoke-tested against both live and mocked upstream responses.
- **Not yet verified live:** A successful Gemini reply (no `GEMINI_API_KEY` is currently configured) and a completed live Magnitude reply (`hf:unsloth/Qwen3.5-4B-MTP-GGUF/Qwen3.5-4B-UD-Q5_K_XL.gguf` was auto-detected via `/inference/v1/models`, and the chat request hit the 4-minute timeout with a clean `504`).

## Technology and layout

- **Frontend:** React 19, Vite 8, plain JSX and CSS.
- **AI providers:**
  - **Local Magnitude** — OpenAI-compatible `GET /inference/v1/models` (5 s probe) and `POST /inference/v1/chat/completions` (240 s timeout, `max_tokens: 4096`, `<think>...</think>` block stripping, explicit `finish_reason === "length"` error).
  - **Google Gemini** — `gemini-3.5-flash-lite` (default, configurable via `GEMINI_MODEL`) through Google's `generateContent` REST API (60 s timeout, `maxOutputTokens: 2048`, no unsupported sampling overrides). Replaces deprecated `gemini-2.5-flash` (shut down Dec 1, 2026).
- **Backend:** A small Node.js HTTP server in `server.js`; no additional runtime dependencies.
- **Development:** `dev.js` starts the API and Vite together. Vite proxies `/api` requests to `http://localhost:3001`.
- **Production:** Vite builds static files into `dist/`; `server.js` serves the build and handles `/api/providers` and `/api/chat`.

Important files:

| File | Responsibility |
|---|---|
| `src/App.jsx` | Chat UI, left/right chat bubbles, provider switcher dropdown, Personal space popover menu, Project Info modal, live status notices, slow-reply hint, local history, message submission, suggestions, responsive navigation |
| `src/App.css` | Chat layout, user/assistant bubbles, provider switcher menu, dark sidebar popover, Project Info modal, status/error notices, responsive and reduced-motion styles |
| `src/projectInfo.js` | Single source of truth for project metadata, technologies, verified file tree, and `https://`-validated `VITE_GITHUB_REPO_URL` |
| `src/index.css` | Global styles and typography |
| `server.js` | Quote-safe `.env` loading, `GET /health`, CORS allowlist, per-IP rate limiting, `GET /api/providers`, `POST /api/chat`, `POST /api/title` (Magnitude + Gemini), `<think>` stripping, graceful shutdown, static serving |
| `dev.js` | Starts and stops Vite and the API server together |
| `vite.config.js` | Dynamic `VITE_BASE_PATH` and development proxy from `/api` to `http://localhost:3001` (hardcoded port) |
| `.github/workflows/deploy.yml` | GitHub Actions workflow building `dist/` and deploying to GitHub Pages |
| `index.html` | Page metadata and title |
| `.env.example` | Template for local server configuration (no real keys) |
| `README.md` | Quick-start and production commands |
| `src/components/` | Older React practice/demo components; they are not currently imported by the chatbot |

## Run it locally

From the project directory:

```sh
npm install
```

Create `.env` from `.env.example` and configure whichever provider(s) you want:

```env
GEMINI_API_KEY=your_actual_api_key
# Optional: GEMINI_MODEL=gemini-3.5-flash-lite

# Optional: MAGNITUDE_BASE_URL=http://127.0.0.1:10100/inference/v1
# Optional: leave empty to auto-detect from GET /inference/v1/models (must be an exact id, not a display name)
# MAGNITUDE_MODEL=

# Optional: leave empty to prefer "magnitude" when ready and fall back to "gemini"
# DEFAULT_PROVIDER=

# Optional: PORT=3001
# Recommended for local-only use on shared networks (server.js defaults to 0.0.0.0 if unset):
# HOST=127.0.0.1
```

Then start both local servers:

```sh
npm run dev
```

Open the Vite URL printed in the terminal, usually `http://localhost:5173`. Restart the dev server after changing `.env`. Create Gemini keys at [Google AI Studio](https://aistudio.google.com/app/apikey); free access, supported models, and quotas depend on Google's current account and service terms.

Production build and local serving:

```sh
npm run build
npm start
```

### Environment variables

| Variable | Default | Notes |
|---|---|---|
| `GEMINI_API_KEY` | *(empty)* | Required only for Gemini; kept server-side |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Override to use another Gemini model |
| `MAGNITUDE_BASE_URL` | `http://127.0.0.1:10100/inference/v1` | Trailing slashes are stripped; `/health` is inferred by replacing `/inference/v1` |
| `MAGNITUDE_MODEL` | *(empty)* | Leave empty to auto-detect the first ID from `data[]`; if set, must match an exact `id` from `data[]` (display names are rejected with a mismatch warning) |
| `DEFAULT_PROVIDER` | *(empty)* | When empty, prefers `magnitude` if ready and falls back to `gemini` if configured; accepts `magnitude` or `gemini` |
| `PORT` | `3001` | Render injects `PORT` automatically (usually `10000`). Note: `vite.config.js` hardcodes proxy target `http://localhost:3001` in dev mode |
| `HOST` | `0.0.0.0` | Set `HOST=127.0.0.1` in `.env` for local-only use on shared networks; keep `0.0.0.0` on Render |
| `ALLOWED_ORIGIN` | *(empty)* | Comma-separated allowed origins (e.g. `https://your-username.github.io`) for cross-origin `/api/*` and `/health` requests (`http://localhost:5173` and `http://127.0.0.1:5173` are always included) |
| `RATE_LIMIT_PER_MIN` | `30` (chat) / `60` (title) | Lightweight in-memory per-IP rate limit behind Render's `X-Forwarded-For` proxy |
| `VITE_API_BASE_URL` | *(empty)* | Backend base URL for split hosting (e.g. `https://your-service.onrender.com`). Leave empty locally to use Vite's `/api` proxy. **Warning:** public in browser bundle |
| `VITE_BASE_PATH` | `/` | Public base path for GitHub Pages subpath hosting (automatically supplied by `actions/configure-pages`) |
| `VITE_GITHUB_REPO_URL` | *(empty)* | Optional public `https://` GitHub repository URL for the Project Info modal. **Warning:** `VITE_*` values are embedded in the public browser bundle — never put secrets here |

## What works today

- Starts the React/Vite frontend and API together with `npm run dev`, and serves production builds with `npm start`.
- `GET /api/providers` probes Magnitude (5 s timeout) and reports Gemini configuration without exposing secrets. Magnitude states are strictly:
  - `ready` — exact model ID available (auto-detected or verified against `MAGNITUDE_MODEL`).
  - `no-model` — Magnitude responds on `/inference/v1/models` or `/health`, but no finished model IDs are available yet (or `MAGNITUDE_MODEL` does not match any available `id`, indicated with `modelMismatch: true`).
  - `offline` — connection refused or probe timeout.
- `POST /api/chat` routes to `magnitude` or `gemini` (auto-selecting `magnitude` when ready and falling back to `gemini` when `DEFAULT_PROVIDER` is unset).
- `POST /api/title` generates short, unique 2–5 word sidebar titles (sanitized to `<= 44` chars, no quotes/markdown/prefixes/trailing punctuation) from a compact window (first 2 turns + latest 4 messages) while avoiding up to 50 `existingTitles`. Uses `max_tokens: 4096` and `<think>` stripping for Magnitude, and no sampling/thinking overrides for Gemini.
- Frontend uses a neutral `"New conversation"` placeholder until the first title arrives, calls `POST /api/title` in the background after replies without blocking chat, refines titles after turns 2 and 3, enforces case-insensitive uniqueness with `" (2)"`, `" (3)"` suffixes, updates by `chatId` via functional `setChats`, silently keeps current titles on failure, and lazily backfills up to 5 legacy raw-prompt chats sequentially on load (and when opening an older chat).
- Keeps `GEMINI_API_KEY` strictly server-side; `.env` parsing preserves `#` inside quoted values.
- Strips `<think>...</think>` blocks (including unclosed trailing `<think>`) from Magnitude replies and surfaces a clear error when `finish_reason === "length"` exhausts the 4,096-token budget.
- Uses a 240 s timeout for Magnitude chat requests and shows a subtle waiting note in the UI after 10 s (for cold model loads).
- Interactive provider switcher in the topbar with live status dots/badges, refresh action, and `localStorage` persistence (`sparrow-provider`).
- Displays status and error notices on both the welcome screen and active chats, and safely parses non-JSON responses in both `server.js` and `src/App.jsx`.
- Malformed percent-encoded URLs in production static serving return `400` instead of throwing.
- Saves chat titles and messages in `localStorage` (`sparrow-chats`) and restores them on refresh.
- Right-aligns user messages in subtle warm neutral rounded bubbles (`max-width: 75%` desktop, `90%` mobile) with the avatar on the far right, while keeping Sparrow replies left-aligned with clean vertical spacing (no full-row horizontal dividers).
- Functional bottom-left **Personal space** popover menu (closes on outside click or `Escape`): shows browser-local summary with active provider/model ID (never keys), quick-switch between Local Magnitude and Google Gemini, refresh status, saved chat count, **Export chats (JSON)** download, **Clear all chats** with inline two-step `Confirm` / `Cancel`, and **About Sparrow**.
- Clickable top-left **`sparrow.`** brand opens a GitHub-ready **Project Info** modal backed by `src/projectInfo.js` (architecture highlights, live configured model badges, technologies, verified file table, and `https://`-validated `VITE_GITHUB_REPO_URL` link / unlinked state).
- Ignores `.env` and other `.env.*` files in Git while allowing `.env.example`.

## Deploying split hosting (GitHub Pages + Render)

### 1. Deploy the backend (`server.js`) to Render Free Web Service
1. Create a new **Web Service** on Render connected to your GitHub repo.
2. Runtime: **Node** (respects `engines.node`: `>=22.0.0 <25.0.0`).
3. Build command: `npm ci` (or leave empty — `server.js` has no runtime dependencies).
4. Start command: `npm start` (`node server.js`).
5. Health check path: `/health` (returns HTTP `200` `{ ok: true }`).
6. Environment variables on Render:
   - `GEMINI_API_KEY` — your Google AI Studio key (secret, server-side only).
   - `GEMINI_MODEL` — `gemini-3.5-flash-lite` (optional default).
   - `DEFAULT_PROVIDER` — `gemini` (recommended on Render so it skips probing localhost Magnitude).
   - `ALLOWED_ORIGIN` — `https://<username>.github.io` (exact origin, no path/trailing slash).
   - `RATE_LIMIT_PER_MIN` — optional (default `30` chat / `60` title per IP per minute).

### 2. Deploy the frontend (`dist/`) to GitHub Pages
1. In your GitHub repo: **Settings → Pages → Build and deployment → Source**, select **GitHub Actions**.
2. In **Settings → Secrets and variables → Actions → Variables**, add:
   - `VITE_API_BASE_URL` = `https://<service>.onrender.com` (no trailing slash).
   - `VITE_GITHUB_REPO_URL` = `https://github.com/<username>/<repo-name>` (optional).
3. Push to `main` (or trigger **Actions → Deploy to GitHub Pages → Run workflow**). `.github/workflows/deploy.yml` passes `VITE_BASE_PATH` from `actions/configure-pages` into `npm run build` and publishes `dist/`.
4. On free-tier cold starts, the UI shows *"Waking up server (can take ~1 min on free hosting)…"* with a **Retry** button if it times out.

## Linking the GitHub repository later

After pushing the project to GitHub (confirm `.env` is ignored first):

1. Add the repository URL to `.env` (restart `npm run dev` or rebuild with `npm run build`):
   ```env
   VITE_GITHUB_REPO_URL=https://github.com/your-username/your-repo
   ```
2. Only `https://` URLs are rendered as active **Open on GitHub ↗** links; when unset or invalid, the Project Info modal shows a muted **GitHub Repository (Not linked yet)** button.
3. Because `VITE_*` values are bundled into public frontend JS, never put API keys or secrets in any `VITE_*` variable.

## Review findings and limitations

### High priority before public deployment

1. **The API has no caller authentication or rate limiting.** Anyone who can reach the production server can call `/api/providers` and `/api/chat` and consume the configured Gemini key's quota or local GPU/CPU. `server.js` still binds to `0.0.0.0` by default (set `HOST=127.0.0.1` in `.env` for local-only use on shared networks). Before public or shared-network deployment, add access control, per-client rate limits, and origin restrictions.
2. **Long conversations eventually stop working.** The server rejects requests with more than 40 messages, while the client keeps sending the entire conversation. Add context-window trimming or summarization before reaching the limit.
3. **Live end-to-end replies remain unverified.** Add a valid `GEMINI_API_KEY` to test Gemini end-to-end, and confirm a completed Magnitude reply once the model is fully loaded and responsive within the 240 s timeout. Never paste keys into chat or commit `.env`.

### Usability and reliability follow-ups

- `vite.config.js` hardcodes `'/api': 'http://localhost:3001'`. If you change `PORT` in `.env`, the Vite dev proxy will not automatically follow it.
- When an API request fails, the user's message stays in conversation history, but there is no dedicated retry action.
- Chat history is local to one browser profile and has no individual chat delete, rename, or cross-device sync (JSON export and Clear all chats are available in the Personal space menu).
- Replies render as plain text (no Markdown/code block formatting, copy-to-clipboard, or streaming responses).
- The `⌘ K` shortcut hint in the sidebar is still presentation-only.
- `npm run lint` passes with 3 pre-existing warnings in the unused `src/components/UseRef.jsx` demo.

## Verification completed

- `npm run build` — passed (`vite build`).
- `npm run lint` — passed with 0 errors and only the 3 pre-existing warnings in `src/components/UseRef.jsx` (the new React Compiler `set-state-in-effect` warning in `src/App.jsx` was fixed).
- Live smoke tests against `server.js`:
  - `GET /api/providers` returned `200`, auto-detected `hf:unsloth/Qwen3.5-4B-MTP-GGUF/Qwen3.5-4B-UD-Q5_K_XL.gguf`, selected `defaultProvider: "magnitude"`, and reported Gemini as unconfigured (`gemini-3.5-flash-lite`).
  - `GET /%E0%A4%A` returned `400 {"error":"Invalid path encoding."}`.
  - `POST /api/chat` with an invalid provider returned `400`.
  - `POST /api/chat` ending with `role: "model"` returned `400`.
  - `POST /api/chat` with `provider: "gemini"` (no key configured) returned `503`.
  - `POST /api/chat` with `provider: "magnitude"` (live) timed out cleanly after 4 minutes with `504`.
- Mocked upstream tests against `server.js`:
  - Magnitude offline + Gemini configured → `defaultProvider: "gemini"`, `magnitude.status: "offline"`.
  - Magnitude empty `data: []` → `defaultProvider: "gemini"`, `magnitude.status: "no-model"`, chat returns `503`.
  - `MAGNITUDE_MODEL` set to a display name not in `data[]` → `status: "no-model"`, `modelMismatch: true`, clear error listing exact available IDs.
  - Magnitude auto-detect + `<think>...</think>` stripping → `200` with clean reply, `max_tokens: 4096`, and `["system", "user"]` roles.
  - Magnitude empty/unclosed `<think>` with `finish_reason: "length"` → `502` with clear token-budget message.
  - `.env` parsing helper preserves `#` inside single- and double-quoted values while still stripping unquoted trailing comments.
  - `POST /api/title` live smoke test: Gemini passed both sample chats (`"Casual Greeting"` in 2.74 s and `"AI Assistant Capabilities"` in 1.69 s). Magnitude (`Qwen3.5-4B` thinking model, `max_tokens: 4096`) passed the greeting chat (`"Greeting and Assistance"` in 25.61 s) and returned a clean `502` token-budget error on the capabilities chat (48.67 s) when thinking consumed all 4,096 tokens; the frontend silently keeps the current title and retries on the next turn.

## Suggested next steps

1. Verify a live Magnitude reply after ensuring the model is loaded/responsive in Magnitude (or test a smaller/non-thinking model ID).
2. Add a valid `GEMINI_API_KEY` to `.env` (never commit it) and test a short Gemini prompt plus a multi-turn exchange.
3. Click through the provider switcher dropdown, welcome-screen error/status notices, and slow-reply hint in the browser (`npm run dev`).
4. Fix the 40-message conversation ceiling with context trimming or summarization, and add retry/delete controls for chats.
5. Add authentication and rate limiting before exposing the server beyond localhost.
