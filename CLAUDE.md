# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

JetPrint is a Windows Electron tray app. A web app ("WebApp" in all user-facing text) POSTs HTML to `http://localhost:8686/print`, and JetPrint prints it silently on a local printer. The repo is public and MIT-licensed; `docs/` (specs, plans, mockups) is gitignored and stays local; never add organisation or hospital names, tokens, or config values to code, docs, fixtures or commits.

**Stack:** Electron 45, Express 5 + multer 2, pino 10, zod 4, TypeScript 6 (nodenext), Tailwind 4 + FlyonUI (overlay plugin only), Vitest 5, Playwright `_electron`, electron-builder 26 (NSIS, per-user) + electron-updater (GitHub). It is **not** Fastify/PM2: those rules in `~/Documents/AGENTS.md` do not apply; its async rules (no floating promises, no `*Sync` on hot paths, timeouts on outbound calls) do.

## Commands

```bash
npm run dev        # build, then electron .
npm run build      # wipes dist/; tsc main+preload+shared → dist/, tsc renderer → dist/renderer, tailwind → dist/renderer/style.css, scripts/build-renderer.mjs copies html/fonts/overlay.js
npm test           # vitest: unit (node), unit-dom (happy-dom, *.dom.test.ts), integration
npx vitest run tests/unit/print-queue.test.ts        # one file
npx vitest run -t "times out a hung job"             # one test by name
npm run test:e2e   # playwright e2e (needs `npm run build` first; port 8686 must be free)
npm run test:soak  # 500-print soak; manual, not in CI
npm run lint       # eslint strictTypeChecked, no-floating-promises = error
npm run typecheck  # tsc --noEmit over src, tests, configs and scripts/*.mjs (checkJs)
npm run dist       # Windows NSIS installer in dist-app/ (builds fine on macOS)
npm run release    # CalVer bump + git-cliff CHANGELOG + tag + push (main only)
```

Do not disable ESLint rules or skip tests to get green.

## Architecture

Everything runs in the Electron main process. `src/main/index.ts` is the composition root; every other module receives its dependencies as arguments so it can be tested without Electron.

- **Startup order** (`index.ts`): `JETPRINT_USER_DATA` → `setPath('userData')` *before* `requestSingleInstanceLock()` (the lock lives in userData) → `disableHardwareAcceleration()` → `whenReady`: paths, logger, wipe `temp_prints/` (only place `*Sync` is allowed), settings store, driver, queue, status tracker, updater, HTTP server (failure such as `EADDRINUSE` is logged and shown, never crashes), IPC, tray, window. IPC handlers are registered before the window loads.
- **HTTP** (`src/main/http/server.ts`): `createHttpApp(deps)` + `startHttpServer(app, 8686, log)` on `127.0.0.1` (required) and `::1` (optional). Middleware order: CORS/PNA → auth (before multer, so rejected uploads never touch disk) → `express.text` → `multer.diskStorage` with UUID names. One error handler maps `HttpError.statusCode`, body-limit errors → 413, everything else → 500. Temp files are removed in `finally`. Responses: `{ success, message?, error? }`.
- **Printer resolution** (`print/filename.ts`): filename `{x}_{PRINTER}.html` → `?printer=` → `X-Printer` → `settings.activePrinter` ("Printer cadangan"). Unknown printer → 422.
- **Queue** (`print/print-queue.ts`): serial, max 50 (→ 503), per-job timeout with `AbortController` (→ 504), `pause()`/`drain()` used by the updater. Emits `start|queued|done|failed` for the status tracker.
- **Driver** (`print/electron-driver.ts`): hidden offscreen sandboxed `BrowserWindow` on session `jetprint-print` (`cache: false`), `webContents.print({ silent: true, deviceName })`, window destroyed in `finally`. Print windows deny `window.open`, block navigation, and load `preload/print-window.ts`, which neutralises the document's own `window.print()`/`close()`. Printer list (`print/printer-cache.ts`) is cached 30 s, times out after 10 s (falls back to the last list, else 503); `listPrinters({ fresh: true })` bypasses the cache (dashboard). `testMode` renders for real but skips the spooler.
- **Logger** (`logging/logger.ts`): async pino destination, rotation checked every 60 s (5 MiB + 3 backups), `readHistory` reads only the file tail. Never log HTML content, `GET /status`, or token values. `onEntry` feeds the dashboard.
- **Settings** (`settings-store.ts` + `shared/settings.ts`): zod schema, per-field fallback on corrupt values, atomic write (tmp + rename), serialised updates. Token is optional: empty = no auth.
- **Updater** (`updater.ts`): checks every 4 h, auto-downloads, installs on quit; `install()` pauses + drains the queue then `quitAndInstall(true, true)`, and resumes the queue if the app is still alive 60 s later.
- **IPC**: `shared/ipc-contract.ts` holds the only source of channel names and types (`InvokeMap`, `EventMap`, `RendererApi`). Adding a channel = add it to `InvokeMap`/`EventMap` and `RendererApi`, a handler in `main/ipc.ts`, and the method in `preload/index.ts`. The preload is sandboxed: it may import only `electron` at runtime (`import type` for everything else).
- **Renderer** (`src/renderer/`): plain TS modules (ESM, `"type": "module"` package.json), no framework. `log-view.ts` holds the testable pieces (500-line cap, `textContent` only, hero state). Visual reference: `docs/mockups/2026-12-05-dashboard/` (local only). CSP forbids inline scripts and network access.
- **Window lifecycle**: closing the dashboard destroys it (memory). The quit decision lives in the dashboard's `closed` handler (`minimizeToTray` off → quit). `window-all-closed` must never quit: hidden print windows fire it too. Events are only sent to the renderer while the window exists.

## Paths

| | Dev | Packaged |
|---|---|---|
| `config.json` | `process.cwd()` (repo root, gitignored) | `%APPDATA%\jetprint` |
| logs | `userData/logs/app.log` | same |
| temp prints | `userData/temp_prints/` (wiped at startup) | same |

## Test hooks (dev builds only, ignored when `app.isPackaged`)

`JETPRINT_TEST_DRIVER=1` (render, no spooler; records to `userData/test-printed.jsonl`), `JETPRINT_USER_DATA=<dir>`, `JETPRINT_PRINT_TIMEOUT_MS=<n>`, `JETPRINT_FAKE_UPDATE=<version>`, `JETPRINT_TEST_HOOKS=1` (`globalThis.__jetprintTest` with an event-loop-delay histogram and `tempDir`). E2E launches Electron with the repo dir and `cwd = userData`, so the repo-root `config.json` is never read.

## Packaging and release

- `electron-builder.yml` ships only `dist/**` and `package.json`; anything the runtime needs must be in `dist/`. Locales are limited to `en-US` and `id`.
- NSIS is one-click per-user (`oneClick: true`, `perMachine: false`): assisted mode always offers an all-users install, which would make updates need UAC.
- `build/installer.nsh`: `customInit` warns when port 8686 is held by something other than JetPrint (skipped on updates); `customUnInstall` removes the autostart values only on a real uninstall (`${isUpdated}` guard). AppData removal is electron-builder's `deleteAppDataOnUninstall`, which also skips updates.
- Port `8686` is hardcoded in `main/index.ts`, the installer script, the renderer and the README. Change them together.
- Versions are CalVer `YYYY.M.PATCH` (Asia/Jakarta month), tags `vYYYY.M.PATCH`. `.github/workflows/release.yml` builds and publishes the installer from a tag; `ci.yml` runs tests on `windows-latest` and gitleaks over the full history.
- Real-hardware checks that automation cannot cover: `docs/manual-test-checklist.md` (local only: `docs/` is gitignored).

## Conventions

- UI text, log messages, API error messages and code comments are Indonesian; the README is English. Call the client "WebApp".
- Commits follow Conventional Commits (they feed the changelog).
