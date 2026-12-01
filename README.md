# Brain Drain

Brain Drain is a personal notes app with three home-screen backpack shortcuts, a dark editor, and voice capture. The same Neon Auth account can sync notes between the Mac browser and the iPhone web app.

## Local development

Use Node.js 24 and run `npm ci`. Create a local `.env` in the project root. Keep it outside version control.

| Variable | Purpose |
| --- | --- |
| `VITE_NEON_AUTH_URL` | Public Neon Auth base URL used by the browser and, by default, the API JWT verifier. |
| `NEON_AUTH_URL` | Optional server override. Use the same Neon Auth project as the browser. |
| `DATABASE_URL` | Server-only PostgreSQL connection string from Neon. The application verifies the Neon TLS certificate and hostname. |
| `OPENAI_API_KEY` | Server-only credential for uploaded-audio transcription. |
| `RESTORE_DATABASE_URL` | Direct server-only PostgreSQL connection string for an isolated restore destination. |

Inspect the target database before applying the additive schema. The first command lists relations and row counts without printing note contents.

```sh
npm run db:inspect
npm run db:migrate
npm run dev:api
```

In a second terminal, run `npm run dev`. Vite proxies `/api` and `/health` to Express on port 3001. `npm run dev:phone` exposes the development frontend to the LAN. Plain HTTP on a phone cannot exercise service-worker installation or features that require a secure context.

## Architecture and recovery

- **Frontend** — React and Vite manage the backpack and note editor. Neon Auth supplies a signed bearer token for API requests. The server derives ownership from the verified JWT subject.
- **Persistence** — Express writes to the `brain_drain` schema on Neon Postgres. Notes, backpacks, and home selection use conditional revisions. Deletes leave tombstones, and a backpack delete checks the revisions of its notes before applying. New accounts receive starter backpacks with stable IDs. Original browser-only storage remains available under its previous key and is left untouched.
- **Offline edits** — The editor stores its account-specific cache, queued mutations, and new-note draft in browser storage. It retries after reconnection and polls for remote changes while open. A known signed-in browser tab can reload offline when its session storage and app shell survive. The first sign-in or a new browser session requires a connection. Browser storage is device- and origin-specific.
- **Conflicts** — A rejected revision keeps the local edits and pauses the queue. Download the recovery JSON, or choose **Use server copy and keep local recovery** to archive the unsynced state on this device and resume with the server copy. To recover individual edits, open the JSON and copy the desired text back into the editor. Recovery files contain note text and should be stored privately.
- **Audio** — Drop a file on the editor or choose **Upload audio**. Play it locally and review the editable transcript before inserting it. MP3, M4A, and WAV are supported up to 25 MiB. English and Spanish send explicit language hints. Spanglish uses automatic language detection with a prompt to preserve both languages. Audio is sent to the transcription provider and is not persisted by Brain Drain.

## Backup and restore

Use PostgreSQL client tools at least as recent as the source server, and use a direct Neon URL for dump and restore. The command uses the system CA store for Neon. The backup contains Brain Drain tables, including tombstones, and should be stored in an access-controlled location.

```sh
npm run db:inspect
npm run db:backup -- /private/path/brain-drain.dump
npm run db:restore -- /private/path/brain-drain.dump
```

Restore accepts a trusted Brain Drain archive and requires a separate destination without a `brain_drain` schema. It applies the archive in one transaction and reports the resulting row counts. Compare those against the source counts before any cutover. Keep the original database available. Neon Auth users and settings are outside this backup. Restored notes remain keyed by the same Neon Auth user IDs. See [PostgreSQL's restore reference](https://www.postgresql.org/docs/current/app-pgrestore.html) and [Neon's connection guide](https://neon.com/docs/connect/connect-from-any-app).

## Deployment and iPhone installation

### Hosted HTTPS with the Mac off

Render Starter is the recommended option for an always-on Brain Drain web service. The included HTTPS URL can be opened from iPhone Safari. Keep the existing Neon database and Neon Auth branch so the same account can open existing notes. Render's free web service can test compatibility, with about a one-minute wake-up after 15 minutes idle. [Render pricing](https://render.com/pricing) · [Free service limits](https://render.com/docs/free) · [Managed TLS](https://render.com/docs/tls).

After approval for the chosen compute plan and its public HTTPS endpoint, create one Render Node web service linked to the Brain Drain GitHub repository. Use these settings.

| Setting | Value |
| --- | --- |
| Git branch | `feature/audio-transcription` until a main merge is approved |
| Runtime | Node.js 24 |
| Build command | `npm ci && npm run build` |
| Start command | `npm start` |
| Health check | `/health` |
| `HOST` | `0.0.0.0` |
| `PORT` | Render-provided |
| `VITE_NEON_AUTH_URL` | The existing Neon Auth base URL, set before building |
| `DATABASE_URL` | The existing Neon connection string, entered as a Render secret |
| `OPENAI_API_KEY` | Optional transcription key, entered as a Render secret |

Render provides the HTTPS origin. Add it to the existing Neon Auth trusted domains and keep the server-side API on that same app origin. Confirm `/health`, sign in from the Mac and from iPhone Safari using the existing account, open the existing School note, then add the web app to the iPhone Home Screen. Test that the installed app retains its session and syncs a note while the Mac is off. [Render web-service setup](https://render.com/docs/web-services).

### Private access while the Mac is on

Use the Mac as the host and Tailscale Serve for private HTTPS. The iPhone and Mac need to be signed into the same tailnet, and the Mac must stay awake with Brain Drain running. Use the free personal option if eligible. Express listens on loopback by default, and Tailscale Serve limits access to the tailnet. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve).

1. After database inspection and schema setup, run `npm run build` and `npm start` on the Mac. Open `http://localhost:3001/health` to check the database connection. The server serves the app and API on the same origin. Set the frontend Auth URL before building and keep the database and transcription credentials in the server environment.
2. Enable MagicDNS and HTTPS certificates in the Tailscale admin console. On the Mac, run `tailscale serve --bg http://127.0.0.1:3001` and read the private HTTPS URL from `tailscale serve status`. [Tailscale HTTPS setup](https://tailscale.com/docs/how-to/set-up-https-certificates).
3. Add that exact HTTPS origin to the existing Neon Auth trusted domains. Use that origin for sign-in and password reset. Test your current login method on the Mac at the HTTPS URL first.
4. On the iPhone, connect Tailscale and open the same HTTPS URL in Safari. Use **Share → Add to Home Screen**, enable **Open as Web App** if offered, and tap **Add**. Open the installed app and sign in to the same Brain Drain account. Create a throwaway note on the Mac, confirm it appears on the iPhone, and sync an edit back. [Apple's iPhone installation guide](https://support.apple.com/guide/iphone/iph42ab2f3a7/ios).

## Verification

Run `npm run lint`, `npm test`, and `npm run build`. The integration suite uses local PostgreSQL through PGlite, local JWTs, and a mocked audio provider. It requires permission to bind loopback ports.
