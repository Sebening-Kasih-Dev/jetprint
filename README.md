# JetPrint

Silent local print bridge for web apps on Windows.

A web app running in any modern browser sends HTML to `http://localhost:8686/print`. JetPrint prints it on a local printer right away, with no print dialog. It replaces old setups that relied on a legacy browser plus a silent-print extension, so the web app can follow current browsers.

JetPrint runs in the system tray, starts with Windows, and updates itself.

## How it works

```
Web app (browser) ──POST /print (HTML)──▶ JetPrint on 127.0.0.1:8686 ──▶ Windows print spooler ──▶ printer
```

- JetPrint listens only on `127.0.0.1` and `::1`. Other machines on the network cannot reach it.
- Print jobs run one at a time from a bounded queue (50 jobs). Each job has a 60-second timeout.
- Each document is rendered in a hidden, sandboxed window with no persistent cache, then printed silently. The window and the temporary file are removed after every job, including when it fails or times out.

## Install

1. Download `JetPrint-Setup-<version>.exe` from [Releases](https://github.com/Sebening-Kasih-Dev/jetprint/releases).
2. Run it. It installs for the current user only, so no administrator rights are needed.
3. Open JetPrint and choose a **backup printer** (*Printer cadangan*). It is used when the web app does not name a printer.
4. Optionally set a **token** in *Pengaturan* (Settings). Use the same token in the web app.

The dashboard is in Indonesian. Closing it keeps JetPrint running in the tray.

### Updates

JetPrint checks GitHub Releases every 4 hours and downloads new versions in the background.

When an update is ready, the dashboard shows **Mulai ulang & perbarui** (Restart & update). Clicking it lets queued jobs finish, then installs the update and restarts JetPrint. If you do not click it, the update installs the next time JetPrint quits, for example when the PC shuts down.

Settings are kept across updates. Uninstalling removes JetPrint's data and the autostart entry.

## Printing from your web app

### Request

`POST http://localhost:8686/print`. The body can be either of these:

- `text/html`: the raw HTML document.
- `multipart/form-data`: one file field containing the HTML.

| Header / parameter | Purpose |
|---|---|
| `Authorization: Bearer <token>` | Required only when a token is set in JetPrint. |
| `X-Filename` or `?filename=` | File name for raw bodies. A name like `anything_PRINTER_NAME.html` selects the printer. |
| `?printer=` | Printer name. |
| `X-Printer` | Printer name. |

**Printer selection order:**

1. The printer in the file name: the text after the first `_` in `{anything}_{PRINTER_NAME}.html`.
2. `?printer=`.
3. `X-Printer`.
4. The backup printer chosen in the dashboard.

The printer must exist on the PC, otherwise JetPrint returns `422`.

```js
async function printHtml(html, printer) {
  let res;
  try {
    res = await fetch('http://localhost:8686/print', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/html',
        'X-Printer': printer,
        Authorization: `Bearer ${JETPRINT_TOKEN}`, // omit when JetPrint has no token
      },
      body: html,
    });
  } catch {
    // JetPrint is not running, or the browser blocked local network access (see below).
    throw new Error('Cannot reach JetPrint on this PC.');
  }
  const body = await res.json();
  if (!body.success) throw new Error(body.error); // message is in Indonesian, safe to show to users
}
```

### Response

The body is always `{ "success": boolean, "message"?: string, "error"?: string }`.

| Status | Meaning |
|---|---|
| `200` | Printed. |
| `400` | Empty body, or a malformed upload. |
| `401` | Token missing or wrong. |
| `413` | Body larger than 10 MB. |
| `422` | No printer could be chosen, or the printer does not exist. |
| `503` | Queue full, or JetPrint is installing an update. Retry after the `Retry-After` seconds. |
| `504` | Printing took longer than 60 seconds, for example because a resource never finished loading. |
| `500` | Any other error, such as the spooler rejecting the job. |

`GET /status` returns `{ "status": "online", "service": "JetPrint" }`. Use it to check whether JetPrint is running.

CORS allows any origin, the headers above, and `Access-Control-Allow-Private-Network`.

### The token

The token is optional and shared by every PC that prints from the same web app.

- **Empty:** any page open in a browser on that PC can print. The dashboard shows a warning.
- **Set:** requests must send `Authorization: Bearer <token>`. Repeated wrong tokens are logged at most once a minute.

### HTML must be self-contained

JetPrint loads the document from a temporary `file://` path, so relative URLs do not resolve. Put CSS inline. Use data URIs or absolute `https://` URLs for images and fonts. A resource that never loads makes the job time out with `504`.

## Browser permission (Local Network Access)

Chrome and Edge ask before an `https://` site may talk to `localhost`. The prompt appears the first time the web app calls JetPrint. Choose **Allow**.

If someone clicked **Block**, or the prompt never appeared:

1. Open the web app, then click the icon left of the address bar.
2. Open **Site settings**.
3. Set **Local network access** (on some versions **Apps on device**) to **Allow**.
4. Reload the page.

You can also use **Reset permissions** in the same panel to get the prompt again.

On managed PCs, administrators can allow the web app ahead of time with the Chrome/Edge enterprise policy `LocalNetworkAccessAllowedForUrls`, for example `["https://webapp.example.com"]`.

JetPrint cannot detect a blocked permission, because the request never reaches it. When a `fetch` to `localhost:8686` fails, the web app should show these steps.

## Troubleshooting

- **A printer is missing.** Install its driver, then press *Muat ulang* (Reload) in the dashboard.
- **A logo does not print.** Use a data URI or an absolute `https://` URL (see above).
- **The dashboard says *Tidak menerima perintah*.** Another program is using port 8686. Close it and restart JetPrint.
- **Asking for help.** Press the clipboard icon in the dashboard and paste the copied report into your support ticket. It contains the version, location name and last error, never the token.

Logs are in `%APPDATA%\jetprint\logs`: a 5 MB active file plus 3 backups. They never contain document content.

## Development

Requires Node.js 26 and npm. Development works on macOS, Linux or Windows. Installers are built for Windows x64.

```bash
npm install
npm run dev          # build, then start Electron
npm test             # unit + integration tests (Vitest)
npm run test:e2e     # Electron end-to-end tests (Playwright); run `npm run build` first
npm run test:soak    # 500-print soak test: memory, event loop, temp files
npm run lint
npm run typecheck
npm run dist         # Windows installer in dist-app/ (works on macOS too)
```

`JETPRINT_TEST_DRIVER=1` renders documents normally but does not send them to the spooler. This env var, and the other test hooks, only work in development builds. To use it:

```bash
npm run build && JETPRINT_TEST_DRIVER=1 npx electron .
curl -H "Content-Type: text/html" -H "X-Printer: PRINTER_LABEL" --data '<h1>hi</h1>' localhost:8686/print
```

### Configuration file

Settings live in `config.json`: in the repo root during development, and in `%APPDATA%\jetprint` in an installed copy. The dashboard writes this file, so you normally never edit it by hand. To start a development setup with known values, copy the example:

```bash
cp config.json.example config.json
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `activePrinter` | string | `""` | Backup printer (*Printer cadangan*): the Windows printer name used when a request names none. |
| `secretToken` | string | `""` | Token the web app must send as `Authorization: Bearer <token>`. Empty turns authentication off. See [The token](#the-token). |
| `minimizeToTray` | boolean | `true` | Closing the dashboard keeps JetPrint running in the tray. When `false`, closing it quits JetPrint. |
| `startOnBoot` | boolean | `true` | Start JetPrint when the user signs in to Windows. |
| `locationName` | string, max 100 chars | `""` | Label for this PC, shown in the dashboard, on the test page and in the support report. |

Each field is checked on its own: an invalid value falls back to its default without affecting the other fields, and unknown keys are dropped. `config.json` is gitignored. Never commit a real token or location name.

### Releasing

Versions use CalVer: `YYYY.M.PATCH`, for example `2026.12.0`.

On an up-to-date, clean `main`, run:

```bash
npm run release
```

The script computes the next version, updates `package.json` and `CHANGELOG.md` (git-cliff, Conventional Commits), commits, tags `vYYYY.M.PATCH`, and pushes. GitHub Actions then runs the tests on Windows, builds the installer, and publishes the GitHub Release that installed copies update from.

## License

[MIT](LICENSE) © 2026 Sebening-Kasih-Dev
