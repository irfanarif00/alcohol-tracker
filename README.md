# Alcohol Consumption Tracker

A lightweight Progressive Web App (PWA) for logging how much alcohol people drink and warning them to space out their drinks. Works standalone offline via `localStorage` or synced across multiple devices via an optional **Supabase** backend.

## Features

- **Installable PWA** — installable on iOS (Add to Home Screen) and Android/desktop, with offline app-shell caching (`public/sw.js`).
- **Per-user tracking** — enter a User ID with substring autocomplete; load an existing user or create a new one.
- **Log drinks** — record an amount with quick-preset buttons, timestamped automatically.
- **Waiting-time warning** — set the minutes to wait between drinks (default 60); a warning shows if a user tries to drink too soon.
- **Statistics** — total consumption, consumption in the last 2 hours, time since last drink, and a 6-hour rolling bar chart.
- **Multi-device Cloud Sync (optional)** — connect multiple devices to a Supabase project in Settings using a shared **Room Code** and **Passphrase** to sync drink records and wait thresholds in real time.
- **Encrypted backup & import** — download or restore AES-256-GCM encrypted `.json` backups.

## Tech stack

- [Vite](https://vitejs.dev/) + [React 18](https://react.dev/)
- [Tailwind CSS](https://tailwindcss.com/) (with dark mode)
- [@supabase/supabase-js](https://supabase.com/docs/reference/javascript/introduction) for optional multi-device sync & Realtime
- [date-fns](https://date-fns.org/) for time calculations
- [lucide-react](https://lucide.dev/) for icons
- Data persisted locally in `localStorage` (and optionally synced to Supabase Postgres)

## Multi-device sync setup (Supabase)

1. Create a Supabase project (or use an existing one).
2. Open **SQL Editor** in your Supabase dashboard and execute [`supabase/schema.sql`](supabase/schema.sql) (also viewable/copyable inside the app under **Settings → Cloud Sync → ?**).
3. In the app, open **Settings → Cloud Sync (Supabase)** and enter:
   - **Project URL** and **Publishable / Anon Key** (from **Project Settings → API Keys**)
   - A shared **Room Code** and **Room Passphrase**
4. Repeat step 3 with the same credentials, Room Code, and Passphrase on every device you want to sync.

## Getting started

```bash
npm install      # install dependencies
npm run dev      # start the dev server (with hot reload)
```

Then open the URL Vite prints (default http://localhost:5173).

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite dev server with HMR |
| `npm run build` | Build the production bundle to `dist/` |
| `npm run preview` | Preview the production build locally |
| `npm run deploy` | Build and publish `dist/` to the `gh-pages` branch |

## Deployment

The app is deployed to **GitHub Pages** via the `gh-pages` package:

```bash
npm run deploy
```

> **Note:** `vite.config.js` sets `base: '/alcohol-tracker/'`. This must match the repository name, or assets will fail to load on the deployed site.

## Data & privacy

All data lives in the browser's `localStorage` on the device running the app. There is no isolation between users — anyone using the same browser can view, add to, and export every user's records. This is intended for a single shared/kiosk device, not multi-user or multi-device use. Clearing the browser's storage erases all records.
