# API Monitor dashboard

TypeScript, React, Next.js, and TanStack Query. Run the backend on port 3000, then:

```sh
yarn --cwd apps/dashboard install
yarn --cwd apps/dashboard dev
```

Open http://localhost:3001. Set `API_BASE_URL` in `apps/dashboard/.env.local` if the backend runs elsewhere; see `.env.example`.

The browser calls `/api/backend/*`. The Next.js route forwards allowed requests to Express and stores the JWT in an HttpOnly, SameSite cookie. Production HTTPS deployments use a Secure cookie; Docker Compose explicitly disables Secure for local HTTP only.

Screens: overview, traffic, latency, errors, endpoints, raw events, and project settings/API keys. Metrics refresh every 15 seconds; raw event search refreshes on demand. Keys are displayed once and never saved in browser storage.

Frontend source lives in `app/` and `components/` (`.tsx`), with API/proxy helpers and JSON response contracts in `lib/` (`.ts`). Configuration and Node bootstrap scripts use `.mjs`.

Run `yarn --cwd apps/dashboard typecheck` for strict type checking and `yarn --cwd apps/dashboard build` for the production build. The backend API paths, session cookie flow, and UI are unchanged by the TypeScript migration.
