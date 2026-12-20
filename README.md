# YieldFlow

YieldFlow is a web app for recording fixed-income investments and tracing how maturity and interest proceeds are used. It supports owner-scoped portfolios, read-only sharing, salary-savings attribution, workbook import and backup/restore, financial-year interest summaries, and an owner-specific income-tax estimate.

Investment categories are user-configured labels (for example, fixed deposits, SCSS, or bonds); the application does not connect to financial institutions or execute transactions. Tax and payout outputs are estimates or schedule-based records, not tax filing or bank confirmations.

## MVP capabilities

- Create, edit, group, close, renew, and archive investments.
- Record periodic payout schedules and manually recorded financial amounts.
- Link maturity and interest cash events to later investments; record cash settled outside YieldFlow.
- Track monthly salary savings separately from event-funded allocations.
- View owner-wise investment and financial-year interest summaries.
- Calculate an owner-specific income-tax estimate using the selected FY, age, income, deductions, and accounting basis. The calculator is collapsed by default and can be expanded or hidden.
- Import investments from `.xlsx`; export and restore versioned portfolio workbooks.
- Share portfolios as read-only with signed-in users.
- Browse a public demo portfolio when demo mode is enabled.

The income-tax calculator sends only the documented non-identifying tax inputs and aggregate FY interest to its external calculation provider; owner names and investment identifiers remain local. Provider results may be provisional for a selected FY. See the [API reference](docs/API_REFERENCE.md#salary-savings-master-data-and-tax) and [complete guide](docs/COMPLETE_APPLICATION_DOCUMENTATION.md#6-financial-and-business-logic).

Cash integrity is validated by the application before writes. The MongoDB-backed write paths use transactions and a portfolio mutation guard where supported; this is not a separate cash-event ledger. The deferred `CashEventReservation` ledger is not part of the MVP.

## Prerequisites

- Node.js compatible with Vite 8: `^20.19.0` or `>=22.12.0`. `package.json` does not pin a Node version.
- npm.
- MongoDB. Renewal, investment cash validation, salary mutations, confirmed import, and restore rely on MongoDB transactions; use a replica set or sharded deployment for these workflows.
- A Google OAuth web client ID for Google sign-in.

## Local setup

1. Install packages:

   ```sh
   npm install
   ```

2. Create a `.env` file in the repository root. There is currently no checked-in `.env.example` template. Set at least:

   ```dotenv
   SERVER_MONGO_URI=mongodb://127.0.0.1:27017/yieldflow
   SERVER_GOOGLE_CLIENT_ID=your-google-web-client-id
   SERVER_SESSION_SECRET=replace-with-a-long-private-random-secret
   SERVER_ALLOWED_ORIGINS=http://localhost:5173
   SERVER_PORT=4000
   VITE_GOOGLE_CLIENT_ID=your-google-web-client-id
   VITE_API_PROXY_TARGET=http://localhost:4000
   ```

   Keep the server session secret private. The Vite Google client ID is public and must match the server's configured client ID. Do not put secrets in any `VITE_` variable.

3. Configure the Google OAuth client with `http://localhost:5173` as an authorized JavaScript origin. If using redirect sign-in instead of the default popup flow, also register `http://localhost:4000/api/auth/google/redirect` as an authorized redirect URI.

4. Start the frontend and API:

   ```sh
   npm run dev
   ```

   Vite serves the app at `http://localhost:5173` and proxies `/api` to `http://localhost:4000` using `VITE_API_PROXY_TARGET`. The API connects to MongoDB at startup. See [getting started, configuration, and operations](docs/COMPLETE_APPLICATION_DOCUMENTATION.md#3-developer-setup-and-configuration).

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
- [AI market opportunity radar scope](docs/AI_MARKET_OPPORTUNITY_RADAR_SCOPE.md) — a future proposal, not a description of an implemented feature.
- [Security audit](docs/SECURITY_AUDIT.md) — recorded security findings, mitigations, and verification status.

## Important limitations

- No bank connectivity, automatic transaction execution, tax filing, or family-workspace model.
- The portfolio tax-estimation summary and the external-provider income-tax calculator are estimates, not tax advice or filing outputs. The calculator may show provisional/unverified tax rules.
- Event allocations and settlements remain embedded in investment records; there is no standalone cash-event reservation ledger.
- `netlify.toml` configures static frontend hosting only. The Express API is deployed separately; backend hosting configuration and release automation are not defined by this repository.
