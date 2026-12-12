# Seconds daily-quote Worker

Runs on Cloudflare as `seconds` → https://seconds.russell-pitchers.workers.dev

- Every day at 03:00 UTC (05:00 SAST) it sends Amorette the day's Plato line.
- Her "Ek dink aan jou" buttons in the app (patchlab.co.za/seconds/app) notify De Wet.
- Storage: KV namespace `seconds-kv` bound as `KV` (holds the notification keys, subscriptions and ping log).

The live code was pasted into the Cloudflare dashboard editor as a single bundled file.
To update: edit `src/`, then bundle and paste it into the dashboard editor (or deploy with wrangler):

    npx esbuild src/index.js --bundle --format=esm --platform=neutral --minify --charset=ascii --outfile=dist/worker.js

Add quotes at the end of `src/quotes.js`.
