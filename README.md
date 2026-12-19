# YieldFlow

YieldFlow is a web app for recording fixed-income investments and tracing how maturity and interest proceeds are used. It supports owner-scoped portfolios, read-only sharing, salary-savings attribution, workbook import and backup/restore, and financial-year tax estimates.

Investment categories are user-configured labels (for example, fixed deposits, SCSS, or bonds); the application does not connect to financial institutions or execute transactions. Tax and payout outputs are estimates or schedule-based records, not tax filing or bank confirmations.

## MVP capabilities

- Create, edit, group, close, renew, and archive investments.
- Record periodic payout schedules and manually recorded financial amounts.
- Link maturity and interest cash events to later investments; record cash settled outside YieldFlow.
- Track monthly salary savings separately from event-funded allocations.
- View owner-wise investment and tax-estimation summaries.
- Import investments from `.xlsx`; export and restore versioned portfolio workbooks.
- Share portfolios as read-only with signed-in users.
- Browse a public demo portfolio when demo mode is enabled.

Cash integrity is validated by the application before writes. It is not a database-level concurrency lock. The deferred `CashEventReservation` ledger is not part of the MVP.

## Prerequisites

- Node.js compatible with Vite 8: `^20.19.0` or `>=22.12.0`. `package.json` does not pin a Node version.
- npm.
- MongoDB reachable by the API. Renewal, confirmed import, and restore use MongoDB transactions, so use a replica set or sharded deployment for those workflows.
- A Google OAuth web client ID for Google sign-in.

## Local setup

1. Install packages:

   ```sh
   npm install
   ```

2. Copy the safe example and edit the required values:

   ```powershell
   Copy-Item .env.example .env
   ```

   On macOS/Linux, use `cp .env.example .env`. Set `SERVER_MONGO_URI`, `SERVER_GOOGLE_CLIENT_ID`, and a private `SERVER_SESSION_SECRET`. Set `VITE_GOOGLE_CLIENT_ID` to the matching public web client ID. The example uses local defaults for port 4000, Vite port 5173, and local MongoDB.

3. Configure the Google OAuth client with `http://localhost:5173` as an authorized JavaScript origin. If using redirect sign-in instead of the default popup flow, also register `http://localhost:4000/api/auth/google/redirect` as an authorized redirect URI.

4. Start the frontend and API:

   ```sh
   npm run dev
   ```

   Vite serves the app at `http://localhost:5173` and proxies `/api` to `http://localhost:4000` using `VITE_API_PROXY_TARGET`. The API connects to MongoDB at startup. See [getting started, configuration, and operations](docs/COMPLETE_APPLICATION_DOCUMENTATION.md#3-developer-setup-and-configuration).


## AI investment research (optional)

The dashboard includes an AI-assisted educational portfolio review when the API server is configured with both server-only variables:

- `SERVER_AI_PLATFORM_URL`: base URL of the deployed AI Execution Platform (the route appends `/health` and `/v1/execute`).
- `SERVER_AI_PLATFORM_API_KEY`: YieldFlow consumer key accepted by that platform.

Keep the API key only in the backend deployment's secret environment; never use a `VITE_*` variable or commit credentials. The browser silently requests the same-origin `/api/ai/health` endpoint at startup. That endpoint checks the AI service with a short timeout and does not delay app loading.

AI research is available to the portfolio owner only; read-shared guests and admin-selected other-owner portfolios are blocked until explicit owner consent is implemented. The backend allowlists a limited set of investment attributes and excludes account numbers, holder names, branch details, notes, record IDs, and funding links. Requests are rate limited and are not saved by YieldFlow.

The opportunity universe is initially limited to government securities, bank fixed deposits, and corporate bonds with qualifying ratings (long-term AAA to AA- or short-term A1+ from a named agency). Market records live in the versioned `marketOpportunities` collection. Admins can review/add records through `POST /api/admin/market-opportunities`; only active, verified records with HTTPS provenance and current effective/freshness dates are returned by `GET /api/market-opportunities`. A new record can supersede an older version with the same product key. Category freshness defaults are 2 days for government securities, 14 days for bank FD rate cards, and 2 days for corporate bonds.

**Important market-data limitation:** this is currently a controlled, admin-reviewed catalogue, not an automatic live-market feed. YieldFlow does not scrape bank, RBI, exchange or rating-agency websites, and the Groq-backed AI Execution Platform does not provide web search. Until approved records are entered or a separately reviewed data connector is implemented, the UI will correctly report that no current verified opportunities are available. AI can explain supplied records but cannot create market rates, ratings, product terms or availability. See [market opportunity research scope](docs/AI_MARKET_OPPORTUNITY_RADAR_SCOPE.md).

## Common commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run Vite and Express together |
| `npm run client` | Run Vite only |
| `npm run server` | Run Express only |
| `npm test` | Run the Node test suite |
| `npm run lint` | Run ESLint |
| `npm run build` | Create the production frontend in `dist/` |
| `npm run preview` | Preview the built frontend locally |
| `npm run seed:demo` | Replace demo-owner investment data in the configured MongoDB database |

Use `seed:demo` only with a development database: the script deletes existing investment records for the configured demo owner before inserting its snapshot.

## Documentation

- [Complete application guide](docs/COMPLETE_APPLICATION_DOCUMENTATION.md) — product scope, architecture, data model, financial rules, security, setup, testing, deployment, and maintenance.
- [API reference](docs/API_REFERENCE.md) — implemented routes, access requirements, request contracts, responses, and side effects.

## Important limitations

- No bank connectivity, automatic transaction execution, tax filing, or family-workspace model.
- The tax engine is a simplified estimate; its assumptions and schedule differences are documented in the [financial logic section](docs/COMPLETE_APPLICATION_DOCUMENTATION.md#6-financial-and-business-logic).
- Event allocations and settlements remain embedded in investment records. Read-check-write cash validation can race under concurrent writes.
- `netlify.toml` configures static frontend hosting only. This repository does not define a production API hosting target or automated deployment pipeline.
