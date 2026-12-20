# YieldFlow — Application and Developer Guide

This guide describes the implementation currently in this repository. Source code and tests remain authoritative; a documented behavior is not a promise that an external bank or tax authority follows the same rule.

- [API reference](./API_REFERENCE.md)
- [Repository README and quick start](../README.md)

## 1. Product and MVP scope

YieldFlow records fixed-income investments and traces how proceeds are reused. It is intended for individuals tracking investments across owners and institutions; master-data owner names are portfolio labels, not separate login accounts.

Implemented workflows include investment entry/editing and lifecycle tracking; recurring interest and maturity cashflow views; reinvestment allocations and external settlements; separate monthly salary-savings tracking; owner/institution/instrument master data; portfolio interest estimates; an owner-specific income-tax calculator backed by an external calculation API; read-only portfolio sharing; `.xlsx` import; portfolio backup/restore; and an optional public demo. The income-tax calculator is collapsed by default and can be expanded or hidden from its section header.

Instrument types are configurable labels (for example, FD, SCSS, or bond). The app does not implement a separate bank-specific calculation engine for every label. It does not connect to banks, verify actual bank credits, initiate payments, file taxes, or provide a family workspace. The reservation ledger is deferred: event consumption remains in embedded investment records and is checked in application code.

## 2. Architecture

```mermaid
flowchart LR
  Browser["React SPA (Vite)"]
  API["Express 5 API"]
  DB[("MongoDB")]
  GoogleID["Google Identity Services"]
  GoogleToken["Google tokeninfo endpoint"]
  Drive["Google Drive API"]

  Browser -->|"JSON, multipart, cookie session"| API
  API -->|"Mongoose models"| DB
  Browser -->|"Google sign-in / Drive consent"| GoogleID
  API -->|"Verify ID token and audience"| GoogleToken
  Browser -->|"User-authorized file backup"| Drive
```

The browser is a React 19 single-page app. There is no React Router dependency; `src/App.jsx` coordinates session, active portfolio, and view state. Feature components and domain helpers live under `src/features/`. Shared tax, master-data, import, demo, and backup contracts are under `shared/`.

The API starts in `server/index.js`, configures Express security and parsing middleware, constructs services/schemas, and registers route modules. Mongoose models are in `server/models/index.js`; route groups are in `server/routes/`; reusable validation, auth, access, cash-integrity, and audit helpers are in `server/services/`.

Important modules:

| Area | Responsibility |
| --- | --- |
| `src/features/deposits/` | Investment normalization, payout event generation, cash display, and event timeline |
| `src/features/dashboard/` | Dashboard filters and derived portfolio/cash summaries |
| `src/features/salary/` | Salary target attribution and summaries |
| `src/features/tax/IncomeTaxCalculator.jsx` | Expandable owner-specific FY income-tax calculator and provider-result presentation |
| `src/features/settings/BackupRestorePanel.jsx` | Workbook export/restore UI and optional browser-to-Drive backup |
| `server/services/schemas.js` | Zod request and backup schemas |
| `server/services/core.js` | Session/auth middleware, portfolio access, import normalization, cash validation, and common helpers |
| `server/services/workbooks.js` | ExcelJS parsing, workbook construction, and backup validation |
| `server/services/backupEncryption.js` | Per-owner AES-256-GCM data-key wrapping and authenticated `.yfb` backup encryption/decryption |
| `shared/fyTaxEngine.js` | Daily accrual allocation and simplified tax estimate |
| `shared/investmentImport.js`, `shared/systemBackup.js` | Workbook headers, sheet names, and supported backup versions |

Request flow: the API loads the cookie session, applies request ID/security middleware, validates route input with Zod, resolves portfolio access when needed, performs the route operation, and serializes JSON or an encrypted `.yfb` backup response. Validation errors commonly include `message`, `requestId`, and `issues`; unexpected errors are logged server-side and returned as a generic 500 response with a request ID. See the [API reference](./API_REFERENCE.md) for all implemented routes.

### External integrations and dependencies

- React/Vite render and bundle the frontend; Express handles the HTTP API.
- Mongoose connects to MongoDB.
- Zod validates request payloads and backup records.
- ExcelJS reads and writes the internal `.xlsx` workbook; backup downloads are encrypted server-side into `.yfb` files using AES-256-GCM. Multer holds uploads in memory, subject to `SERVER_UPLOAD_MAX_MB`.
- Backup encryption uses one random 256-bit data key per portfolio owner. MongoDB stores only that key wrapped with `SERVER_BACKUP_MASTER_KEY` in the `backupEncryptionKeys` collection. The master key is never sent to the browser or stored in MongoDB.
- Google Identity Services supplies sign-in credentials and browser OAuth tokens. The API checks sign-in ID tokens with Google's tokeninfo endpoint. The browser uses the Google Drive API only when the user chooses Drive backup.
- Helmet, CORS, and express-rate-limit provide HTTP security headers, origin policy, and route-class limits.

There is no bank API, payment processor, scheduled job, message queue, or automatic backup service in the repository.

## 3. Developer setup and configuration

### Prerequisites

- Node.js meeting the installed Vite 8 engine requirement: `^20.19.0` or `>=22.12.0`. `package.json` does not declare its own `engines` range.
- npm.
- MongoDB. Renewal, committed workbook import, and backup restore use transactions; configure MongoDB as a replica set or sharded cluster for those workflows. A standalone local server may allow ordinary reads/writes but not those transactional operations.
- A Google OAuth web client ID. Configure the local frontend origin `http://localhost:5173`; add the backend redirect URI only when using redirect sign-in.

### Local run

```sh
npm install
```

Create a `.env` file in the repository root; there is currently no checked-in `.env.example` file. Set at least:

- `SERVER_MONGO_URI` to the development database.
- `SERVER_GOOGLE_CLIENT_ID` to the Google web client ID.
- `SERVER_SESSION_SECRET` to a long, private random value.
- `SERVER_BACKUP_MASTER_KEY` to a base64-encoded random 32-byte key (generate with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`).
- `SERVER_ALLOWED_ORIGINS=http://localhost:5173`.
- `VITE_GOOGLE_CLIENT_ID` to the same public Google web client ID.

Then run:

```sh
npm run dev
```

Vite runs on its default local port (5173) and proxies `/api` to the target in `VITE_API_PROXY_TARGET` (4000 in the example). The API listens on `SERVER_PORT` (4000 in the example) and connects to MongoDB at startup. `npm run client` and `npm run server` run one side separately.

Popup sign-in is the default. For `VITE_GOOGLE_SIGN_IN_UX_MODE=redirect`, register the API callback `/api/auth/google/redirect` as an authorized redirect URI. For local development that is `http://localhost:4000/api/auth/google/redirect`.

### Environment variables

There is currently no checked-in `.env.example` template; use the variable table below to create the local file. Never commit real credentials. Every `VITE_` value is public build-time configuration and must not contain a secret.

| Variable | Use and default |
| --- | --- |
| `SERVER_PORT` | API listen port; defaults to `4000`. |
| `SERVER_MONGO_URI` | Required MongoDB connection string. |
| `SERVER_GOOGLE_CLIENT_ID` | Required Google ID-token audience. |
| `SERVER_SESSION_SECRET` | Required secret used to hash session tokens. |
| `SERVER_BACKUP_MASTER_KEY` | Required for encrypted backup export/restore; base64-encoded cryptographically random 32-byte master key. Keep it server-side only and never commit it. |
| `SERVER_ALLOWED_ORIGINS` | Comma-separated browser origins; required in production. |
| `SERVER_ADMIN_EMAILS` | Comma-separated emails assigned admin role at Google sign-in. |
| `SERVER_COOKIE_SAME_SITE` | Cookie policy; defaults to `lax` (recognized effective values are `lax`, `strict`, and `none`). |
| `SERVER_COOKIE_SECURE` | Cookie Secure flag; inferred from production if unset. `none` requires HTTPS/Secure in browsers. |
| `SERVER_SESSION_COOKIE_NAME` | Session cookie name; defaults to `yieldflow_session`. |
| `SERVER_SESSION_TTL_DAYS` | Session lifetime; defaults to 30 days. |
| `SERVER_UPLOAD_MAX_MB` | Maximum parsed workbook payload; defaults to 5 MB. Multipart upload permits an additional 1 KB for the encrypted `.yfb` envelope header. |
| `SERVER_BACKUP_PREVIEW_ROW_LIMIT` | Backup preview row limit; defaults to 8. |
| `SERVER_CSRF_STRICT_ORIGIN` | Enforces Origin/Referer checks on writes; defaults to `true`. |
| `SERVER_TRUST_PROXY` | Trust one proxy hop when `true`; set only when deployment topology requires it. |
| `SERVER_RATE_LIMIT_WINDOW_MS` | Shared rate-limit window; defaults to 900000 ms. |
| `SERVER_AUTH_RATE_LIMIT_MAX` | Auth requests per window; defaults to 20. |
| `SERVER_WRITE_RATE_LIMIT_MAX` | General writes per window; defaults to 120. |
| `SERVER_IMPORT_RATE_LIMIT_MAX` | Import/backup-preview requests per window; defaults to 10. |
| `SERVER_BACKUP_RESTORE_RATE_LIMIT_MAX` | Backup restore/permanent-delete requests per window; defaults to 5. |
| `SERVER_HEALTH_DETAIL_TOKEN` | Optional token for detailed health; also accepted as `X-Health-Token` or `token` query. |
| `SERVER_DEMO_ENABLED` | Demo availability; defaults to enabled outside production and disabled in production. |
| `SERVER_DEMO_OWNER_ID` | Demo data owner key; defaults to the shared demo constant. |
| `SERVER_DEMO_RATE_LIMIT_MAX` | Demo request limit; defaults to 120 per shared window. |
| `NODE_ENV` | Runtime environment. `production` enables production origin/startup behavior; tests set `test`. |
| `SERVER_DISABLE_START` | Internal test-harness switch that suppresses server startup and dotenv loading; not normally set by operators. |
| `VITE_GOOGLE_CLIENT_ID` | Public Google client ID used by browser identity and Drive flows. |
| `VITE_API_BASE_URL` | Optional absolute API origin for deployed cross-origin frontend/API. Blank uses relative `/api`. |
| `VITE_API_PROXY_TARGET` | Vite development proxy target; example is `http://localhost:4000`. |
| `VITE_GOOGLE_IDENTITY_SCRIPT_URL` | Google Identity script URL; defaults to Google's client script. |
| `VITE_GOOGLE_SIGN_IN_UX_MODE` | `popup` by default; `redirect` selects redirect sign-in. |
| `VITE_GOOGLE_ACCESS_TOKEN_REFRESH_SKEW_SECONDS` | Refresh access tokens this many seconds early; defaults to 60. |
| `VITE_GOOGLE_DRIVE_SCOPE` | Drive authorization scope; defaults to `drive.file`. |
| `VITE_GOOGLE_DRIVE_BACKUP_FOLDER_NAME` | App-managed Drive folder name; defaults to `YieldFlow Backups`. |
| `VITE_GOOGLE_DRIVE_API_PAGE_SIZE` | Drive search page size; defaults to 10. |
| `VITE_DEFAULT_BACKUP_DESTINATION` | Initial backup destination selection; defaults to `local`. |
| `VITE_SESSION_WARNING_MINUTES` | Client inactivity warning; defaults to 55 minutes. |
| `VITE_SESSION_TIMEOUT_MINUTES` | Client inactivity timeout; defaults to 60 minutes. |
| `VITE_SESSION_ACTIVITY_THROTTLE_SECONDS` | Client activity update throttle; defaults to 15 seconds. |
| `VITE_DASHBOARD_PREVIEW_LIMIT` | Dashboard preview count; defaults to 3. |
| `VITE_DASHBOARD_UPCOMING_CASH_WINDOW_DAYS` | Upcoming cash horizon; defaults to 30 days. |
| `VITE_DEPOSIT_MATURING_SOON_WINDOW_DAYS` | Maturing-soon horizon; defaults to 45 days. |
| `VITE_DEPOSIT_GROUP_SECTION_LIMIT` | Deposit group section limit; used by the deposit list. |

`dotenv` loads `.env` for the API unless `SERVER_DISABLE_START=true` (test harness use). The Vite variables are read at build time, not by the API process. Keep local secrets out of version control.

### Common setup problems

| Symptom | Check |
| --- | --- |
| API exits immediately with a missing configuration error | Confirm `.env` exists at the repository root and contains `SERVER_MONGO_URI`, `SERVER_GOOGLE_CLIENT_ID`, and `SERVER_SESSION_SECRET`. |
| API starts but MongoDB is unreachable | Check the URI, network access, and database availability. Transaction workflows also require a replica set or sharded deployment. |
| Google sign-in fails | Ensure the same web client ID is configured for server and Vite, the frontend origin is authorized, and the token belongs to that client. For redirect mode, register the backend callback URI. |
| Browser reports a CORS/origin error | Add the exact frontend origin (scheme, host, and port) to `SERVER_ALLOWED_ORIGINS`; in production the API will not start with an empty list. |
| Renewal/import/restore fails with transaction errors | Use a MongoDB topology that supports transactions; successful API startup alone does not establish that transactions are available. |
| Workbook upload is rejected for size | Check `SERVER_UPLOAD_MAX_MB` and stay within the configured Multer limit. |
| Encrypted backup export/restore reports a key configuration error | Set `SERVER_BACKUP_MASTER_KEY` on the backend as the base64 encoding of exactly 32 random bytes. Never put it in a `VITE_` variable. |
| Detailed health returns 404 | Use an admin session or configure and supply `SERVER_HEALTH_DETAIL_TOKEN`; other callers intentionally see a hidden route. |
| Google Drive backup is unavailable | Configure the public `VITE_GOOGLE_CLIENT_ID`, ensure the browser can load Google Identity Services, and complete the requested Drive authorization. Local download does not require Drive access. |

## 4. Data model and persistence

`server/models/index.js` defines these MongoDB collections:

| Collection | Main fields / declared constraints |
| --- | --- |
| `investments` (`Deposit`) | Flexible (`strict:false`) investment documents; `id` is required, unique, and indexed. Mongoose timestamps are enabled. No owner index is declared in this schema. The API owns `ownerUserId` and actor fields. |
| `portfolioMutationGuards` (`PortfolioMutationGuard`) | One owner-scoped revision document used by transaction-backed portfolio mutations to serialize competing mutation attempts. |
| `salarySavings` (`SalarySaving`) | `id`, `ownerUserId`, `salaryMonth`, positive-at-API `amount`, embedded `unavailable[]`, embedded `investmentAllocations[]`, notes and actor fields. `id` and `ownerUserId` are indexed; unique `(ownerUserId, salaryMonth)` index; timestamps enabled. |
| `masterData` (`MasterData`) | One document per portfolio owner with `owners[]`, `institutions[]` and `instrumentTypes[]`. Unique/indexed `ownerUserId`. |
| `users` (`YieldflowUser`) | Google subject, verified email, display name, photo, `systemRole`, and last login. Google subject and email are unique/indexed; `systemRole` is indexed. |
| `sessions` (`YieldflowSession`) | Unique hashed token, indexed user ID and expiry, last-seen time, and a MongoDB TTL index on `expiresAt` for expired-session cleanup. |
| `portfolioShares` (`PortfolioShare`) | Indexed owner ID, guest ID/email, and status; permission and status fields. Unique `(ownerUserId, guestUserId)` index. |
| `auditLogs` (`YieldflowAuditLog`) | Indexed actor, action, and target-owner fields; timestamps and mixed before/after/metadata values. No retention cleanup is implemented. |

There is no separate cash-event or `CashEventReservation` collection. Do not treat computed events or embedded allocations as a ledger with transactional concurrency guarantees.

### Investment and relationship fields

Investment data includes identity (`id`, `srNo`), portfolio owner and actor IDs, holder/funding labels, institution/branch/account labels, configurable instrument type, rate and calculation/payout settings, principal and user-recorded maturity amounts, investment/maturity/closure dates, status, soft-delete flags, and notes. `tenureYears`, `tenureMonths`, `tenureDays`, `totalInterestEarned`, `tdsPercent`, and `tdsAmount` may be stored from UI/import normalization; they are not all independently authoritative. `allocations[]` and `cashSettlements[]` are embedded arrays:

- `allocations[]`: `{ eventId, amount }` stored on the destination investment; `eventId` points to a source event.
- `cashSettlements[]`: `{ eventId, amount, settledAt? }` stored on the source investment; represents proceeds settled outside the app.
- `parentInvestmentId`: optional renewal lineage from a successor to its predecessor.

Event IDs are deterministic strings: `maturity:<investmentId>` and `interest:<investmentId>:<YYYY-MM-DD>`. No database foreign key enforces these relationships; API validation resolves them against same-owner investment records and generated payout events.

Salary links are separate from cash-event allocations. A salary-savings month can contain unavailable funds and investment allocations; renewal can transfer a selected amount from a parent-linked salary month to a successor. For other investments funded by maturity cash, salary attribution is derived on display, proportionally to the share of the source's post-tax maturity proceeds reinvested; it is not stored as a duplicate salary allocation. An explicit salary link takes precedence over derived attribution for that month and investment. Closed investment links remain historical. The monthly balance is derived from target minus unavailable/current investment amounts; it is not a separate stored cash balance.

`masterData.owners` contains display names, aliases, owner type, and tax slab metadata; it is not an identity or membership collection. `institutions` contain branches; instrument types are labels.

### Ownership, deletion, and retention

Portfolio records are scoped by `ownerUserId` and selected through an authenticated portfolio context. A share links a guest user to an owner portfolio with read permission; it does not create a workspace or change ownership.

Archiving sets `isDeleted` and `deletedAt` rather than removing the document. Archive is blocked while salary links or non-archived child investments with funding allocations exist. Admin permanent deletion first blocks if salary links exist, then removes child cash allocations referring to the deleted source, deletes the source, and writes its audit record inside a MongoDB transaction when connected. Logout deletes its session; expired sessions are removed when accessed. No user/account deletion, audit retention job, or general database cleanup job is implemented.

## 5. Core workflows and transaction boundaries

### Investment lifecycle and cash funding

1. The UI collects investment details and user-entered actual maturity/payout amounts.
2. The API validates the request, assigns portfolio ownership from the authenticated context, and checks all resulting same-portfolio allocations and settlements.
3. Investment create and ordinary update re-read the portfolio, acquire the owner-scoped mutation guard, revalidate cash integrity, and write the investment plus audit record inside a MongoDB transaction when MongoDB is connected. The guard is an application-level serialization mechanism, not a standalone cash-event ledger.
4. A renewal request validates complete financial records for both the closed parent and successor, closes the parent, creates a child with server-assigned `parentInvestmentId`, and optionally creates successor salary links inside a MongoDB transaction. Ownership comes from the authenticated portfolio context. Fast preflight checks are repeated against fresh parent, portfolio, and salary records after acquiring the owner-scoped mutation guard; only the guarded snapshot is used for writes.
5. Cash events are computed from source investments and payout schedules. Available amount is the eligible event's net amount minus allocations and settlements. An allocation can be less than principal; the remainder is not automatically attributed to an event.

Maturity event cash uses the recorded `maturityAfterTax`. A closed investment with `closureDate` uses that as the effective event date; otherwise the contractual maturity date is used. A periodic event is eligible only when its scheduled date is due and it can be regenerated from the source payout schedule. Settlement entries must be stored on the source investment. Combined allocations plus settlements may not exceed eligible net event cash, subject to a small floating-point tolerance.

**Concurrency boundary:** with a transaction-capable MongoDB deployment, investment create/update and renewal acquire the owner-scoped mutation guard inside their write transaction and revalidate/write against that guarded portfolio state. This is application-level serialization backed by MongoDB transactions, not a dedicated cash-event reservation ledger. If MongoDB is unavailable to the test harness or transactions cannot be used, fallback paths do not provide the same concurrency guarantee. Archive dependency checks also use the same owner-scoped mutation guard and transaction, rechecking salary links and active child cash dependencies before soft deletion. Confirmed imports repeat destination duplicate-identity validation after acquiring the guard. The deferred reservation ledger remains unimplemented.

### Import and backup

Investment imports use an `.xlsx` workbook with the `Investments` sheet defined in `shared/investmentImport.js`. Required columns are `Holder`, `Bank or Issuer`, `Account or Certificate No`, `Instrument Type`, `Principal Amount`, `Investment Date`, `Maturity Date`, and `Status`. Dates and numeric values are normalized; dates must be valid and maturity cannot precede investment. Status must be Open or Closed; closed rows require amount received at maturity. Periodic payouts require an amount received each payout, and yearly-fixed mode requires an `MM-DD` interest payment date. Duplicate identities in the file or destination portfolio are rejected. Dry-run validation is the default. A confirmed import acquires the owner-scoped mutation guard, re-reads the destination portfolio, repeats duplicate-identity validation against that current snapshot, then creates investments and updates master data in one MongoDB transaction.

Portfolio backups are ExcelJS workbooks defined by `shared/systemBackup.js`. Current version is 3; versions 1, 2 and 3 are accepted. The server encrypts each generated workbook with the portfolio owner's random AES-256-GCM data key and returns a `.yfb` encrypted backup envelope. The envelope carries a format version, source owner identifier, unique nonce, authentication tag, and ciphertext. The data key itself is wrapped with the server-only `SERVER_BACKUP_MASTER_KEY` and stored in MongoDB; it is created automatically on the owner's first encrypted backup. No user password or key entry is required. The workbook sheets are `Metadata`, `Owners`, `Institutions`, `Branches`, `InstrumentTypes`, `Deposits`, and `Salary Savings`. `Record Data` JSON columns preserve investment/salary payloads. Versions 2 and 3 require the salary sheet; version 1 without it may preserve existing destination salary entries if their links still validate. Preview and restore validate cash references using the authenticated destination owner, not an owner ID trusted from backup records. Cash-integrity errors block restore; questionable legacy financial values can remain warnings for compatibility.

New `.yfb` backups are authenticated and decrypted by the backend before the normal workbook parsing and validation flow. Tampering, wrong keys, unsupported envelope versions, and non-admin cross-owner encrypted restore attempts are rejected. Existing plaintext `.xlsx` backups remain supported for backward compatibility; all newly exported backups are encrypted. Restore replaces the destination owner's investments, salary savings and master data in a MongoDB transaction. It does not import users, sessions, shares, or audit history. If source portfolio identity does not match the destination (or is absent), restore requires explicit confirmation. The browser can download the workbook locally or, after user authorization, upload/update one managed Google Drive file. Drive credentials are not stored by the API. The browser uploads the encrypted `.yfb` bytes to Google Drive; it does not upload a plaintext workbook.

### Backup encryption operational notes and future enhancements

- Configure `SERVER_BACKUP_MASTER_KEY` as a Render secret/environment variable for the backend service. Generate it once as 32 cryptographically random bytes encoded in base64. The backend validates its length and encoding when an encrypted backup operation runs.
- Keep a separately secured offline copy of the master key. If the Render secret and every secure copy are lost, wrapped user keys cannot be recovered and encrypted backups become permanently unreadable. If the master key is exposed, an attacker with the MongoDB key records can unwrap users' data keys.
- Do not put this value in any `VITE_` variable, frontend bundle, source control, MongoDB, logs, or client-visible API response.
- Master-key rotation, key version migration, and automated rewrapping are deliberately out of scope for this release. The stored per-user key record has a format version so a future rotation/migration feature can be added without changing the backup user experience.
- Future enhancements may include managed KMS integration, master-key rotation and rewrapping, and a recovery strategy for catastrophic key loss. None of these workflows is implemented now.


## 6. Financial and business logic

### Recorded values versus calculated values

Principal, interest rate, maturity-before-TDS, maturity-after-TDS, payout values, and actual settlements are entered/imported records; YieldFlow does not retrieve bank statements or independently establish that those values were paid. The UI derives tenure, TDS difference/percentage, and some interest summaries. For example, `tdsAmount` is `max(maturityBeforeTax - maturityAfterTax, 0)`, and `tdsPercent` divides that difference by `max(maturityBeforeTax - principal, 0)`. These are record-derived fields, not proof of tax withheld.

The persisted Mongo investment schema is intentionally flexible. API schemas enforce finite numeric values, positive principal and valid investment/maturity dates on create and on both renewal records, nonnegative selected amounts, and net-not-greater-than-gross checks where both values are present. Partial updates may omit essential fields; the server merges with stored data and validates the complete principal/date set. Early closure dates must not precede the investment date.

### Interest payouts and maturity

Payout modes are `on-maturity`, `quarterly-fy`, and `yearly-fixed`. The selected mode controls generated dashboard/cash events; actual bank payout conventions remain product-specific.

- `on-maturity`: no separate periodic interest events; maturity proceeds are represented by the entered post-TDS maturity amount if available.
- `quarterly-fy`: standard events use FY quarter-end dates (March 31, June 30, September 30, December 31), strictly after investment date and before effective maturity/closure date. The regular event amount uses the entered standard gross/net payout values.
- `yearly-fixed`: generates events on the configured `MM-DD` in each calendar year strictly between investment and effective maturity/closure, using the configured payout amounts. It does not prorate a first/final annual interval.
- `prorated-boundaries-v1`: an optional quarterly schedule that calculates a first partial period to the first later FY quarter end and a final partial period from the last quarter end to effective maturity when needed. Gross suggestion is `principal × annual rate × elapsed days / 365`, rounded to two decimals. Net uses the entered standard net/gross ratio when both are positive; otherwise it applies the configured TDS percentage, defaulting to 10%. `first`/`final` overrides can replace gross and/or net for those boundary events.

The UI's editable net payout can suggest a net value from gross and TDS when no net value has been entered. This suggestion is not evidence of an actual credit. Quarterly/yearly events are date-and-schedule based, while their standard amounts are user-entered; they are not generated from bank-specific compounding rules.

Maturity cash event amount is `maturityAfterTax`; gross display may use `maturityBeforeTax`. For a closed investment with a closure date, the event date is closure date, not contractual maturity. Archive is separate from closure: archiving hides/deletes access logically and does not mean cash was received.

Cash availability is computed as:

```text
available net cash = eligible event net amount - linked allocations - source settlements
```

Maturity sources are eligible on/after effective maturity/closure when a post-TDS amount exists. Interest sources must match a generated event and be due. Allocation and settlement consumption are aggregated together by event ID. The client also displays excess allocated amount as externally funded/top-up, but server validation still rejects total event consumption above the event's eligible net amount.

### Tax estimation

`shared/fyTaxEngine.js` estimates daily interest and clips it to the selected April–March financial year. It uses a 365-day divisor, includes both start and maturity dates in the daily loop, and uses calendar-day accrual. Compounding dates are generated from investment-date month anniversaries (with day-of-month capping); maturity itself is removed as a compounding date. Cumulative products support monthly, quarterly, or yearly compounding and default to quarterly when no supported compounding frequency is selected. Periodic payout products are treated as simple daily interest on original principal. Final tax-view amounts are rounded to whole currency units.

The owner profile is matched by holder/owner display name or configured alias. Its numeric tax slab is applied as a simplified rate. Estimated TDS is always 10% of estimated interest; estimated additional liability is `max(estimated interest × configured slab − estimated TDS, 0)`. The calculation does not model complete Indian income-tax law, thresholds, other income, deductions, tax regime, exemptions, filing, or actual TDS deductions. Stored actual TDS values are not used as the tax engine's estimated-TDS amount. Non-positive principal/rate and zero-day-or-negative timelines produce insufficient-data output; a create request can accept same-day investment/maturity dates even though the tax engine will not estimate them. Do not represent these values as actual tax paid or a filing result.

### Owner-specific income-tax calculator

This is separate from the portfolio's simplified `/api/tax-estimation` summary. The expandable calculator posts the selected FY and owner label to `POST /api/tax-calculation`, together with the accounting basis and non-identifying income/deduction/HRA inputs. The owner's master record stores whether the owner is an HUF, the manually maintained age for Individuals, and residential tax status (`Resident`, `Resident but Not Ordinarily Resident`, or `Non-Resident`). Existing owners default to Individual with age and residential status left incomplete until entered. Age is cleared and not required when the owner is marked as an HUF. It includes non-archived closed investments in the local FY interest breakdown and accrues investments that mature after the selected FY only through that FY's 31 March boundary.

The server calls the free LS Associates public calculation API after checking its `/version` endpoint. The current provider integration supports Resident Individuals only; HUF, RNOR, and Non-Resident profiles can be saved but calculation is blocked with an explicit explanation until a suitable provider integration is available. Only the selected FY, age, regime, numeric income/deduction/HRA values, and aggregate FY interest are sent; owner names and investment-level identifiers/details stay local. Provisional or unverified provider rules are allowed for inspection but must be prominently labelled and must not be relied on for filing or payment. Provider tax is before TDS/TCS/advance-tax credits; credits are displayed separately and are not submitted as provider inputs. The calculator is initially collapsed in the UI. See the [API reference](./API_REFERENCE.md#salary-savings-master-data-and-tax) for the request contract and privacy details.

Closed cumulative products with a recorded gross maturity value may scale the modelled FY accruals to the recorded gross interest. The API omits investments with insufficient data and those outside the selected year. The API response echoes its selected FY in `fy`; `fy` query validation checks a nonempty string length, not a strict year-label format.

**Schedule distinction:** dashboard interest payout events use calendar FY quarter ends and configured yearly fixed dates. Tax-engine `interestPaid` allocation uses investment-anchored monthly/quarterly/yearly boundaries. The selected taxable-interest estimate is accrued interest, not a sum of the dashboard's actual-date event schedule. Therefore payout schedule totals and tax-engine paid amounts need not match.

## 7. Authentication, authorization, and security

- Google Identity Services supplies an ID token. The API verifies it against the configured client ID and requires a verified email, then upserts the user and creates a random session whose hash is stored in MongoDB.
- The session token is sent in an HttpOnly cookie; cookie name, SameSite, Secure, and expiry are configured by environment variables. The browser also applies its own inactivity warning/timeout.
- `requireAuth` protects private APIs. `resolvePortfolioContext` permits the caller's own portfolio, active read shares, and admin-accessible portfolios. Shared guests are read-only. Portfolio writes require owner access or admin role. Sharing management is restricted to regular user role; admin-only operations use `requireAdmin`.
- Admin authority is derived from the configured `SERVER_ADMIN_EMAILS` allowlist during authentication/session resolution; a stale stored admin role is not sufficient by itself.
- Zod strict schemas reject unknown fields on sensitive inputs. Ownership and actor IDs are supplied by the server, not trusted from ordinary writes.
- Helmet configures headers and a CSP. CORS uses `SERVER_ALLOWED_ORIGINS`; in production an empty allowlist prevents startup. With strict origin protection enabled, state-changing requests require an allowed Origin/Referer, except the Google redirect callback's special flow.
- Auth, general writes, imports, backup restore, and demo use separate rate-limit classes. Limits share `SERVER_RATE_LIMIT_WINDOW_MS`.
- `/api/health` is intentionally minimal. Detailed health requires admin access or the configured health token and is otherwise hidden with 404.
- Google Drive backup is initiated by the signed-in user in the browser with the `drive.file` scope by default. Its temporary access token is cached in browser memory/session storage, not by the API. Keep access tokens out of logs and do not place secrets in `VITE_` variables.

There is no family membership model. A share grants read-only portfolio access; it does not transfer ownership or grant write access.

## 8. API and validation reference

The complete endpoint inventory, query/body contracts, access controls, success shapes, and route side effects are in the [API reference](./API_REFERENCE.md). The routes are implemented in `server/routes/`; shared validation is in `server/services/schemas.js`.

## 9. Testing and quality

The project uses Node's built-in `node:test`, strict assertions, and Supertest for Express requests. Most API tests stub Mongoose methods; the backup sandbox verifies workbook paths without connecting to MongoDB. There is no browser automation or component-testing framework in the package scripts.

| Test file | Main coverage |
| --- | --- |
| `tests/financialValidation.test.js` | Numeric/date validation, complete merged updates, and legacy write-schema compatibility |
| `tests/salarySavings.test.js` | Cash event resolution/capacity, updates, renewals, salary calculations/API, workbook compatibility and restore transaction behavior |
| `tests/backupSandbox.test.js` | Synthetic export/preview/restore, authenticated cash checks, no-database sandbox behavior |
| `tests/fyTaxEngine.test.js` | FY clipping, simple/compound assumptions, cross-FY accrual and selected-year reconciliation |
| `tests/interestPayoutSchedule.test.js` | Quarterly proration, overrides, and legacy schedule behavior |
| `tests/depositTimeline.test.js` | Cashflow timeline ordering, closure labels, invalid date omission |
| `tests/dashboardModel.test.js` | Issuer and upcoming-interest summaries |
| `tests/demoMode.test.js` | Demo isolation, demo tax response, availability and rate limiting |
| `tests/securityMiddleware.test.js` | Health privacy, origin/CSRF checks, auth rate limit, strict schema and startup guard |

Commands:

```sh
npm test
npm run lint
npm run build
node --test tests/fyTaxEngine.test.js
```

The `.xlsx` backup sandbox test that depends on an attached fixture may be skipped when that fixture is unavailable. Tests do not validate production OAuth credentials or connect to a production database.

## 10. Deployment and operations

`netlify.toml` configures the static frontend build (`npm run build`), publishes `dist/`, and routes unknown paths to `index.html`. It does not deploy or proxy the Express API. The current production arrangement is a Netlify-hosted frontend (`https://getyieldflow.netlify.app`) with the Express API hosted separately on Render (`https://yieldflow.onrender.com`). The Render service, MongoDB, and their environment settings are managed outside this repository; the repository does not contain backend-host provisioning or deployment automation. The checked-in GitHub Actions workflow is a security/quality workflow, not a production deployment pipeline.

For cross-origin frontend/API deployment:

1. Build with `VITE_API_BASE_URL` set to the API origin.
2. Configure API `SERVER_ALLOWED_ORIGINS` with the exact frontend origin.
3. Use HTTPS and set `SERVER_COOKIE_SAME_SITE=none` and `SERVER_COOKIE_SECURE=true` when cross-site cookies are required.
4. Set `SERVER_TRUST_PROXY=true` only when the API is behind a trusted proxy that supplies the expected forwarding information.
5. Ensure the Mongo deployment supports transactions for renewal/import/restore.

The API emits operational and request error logs to stdout/stderr with request IDs. There is no external log aggregation, alerting, metrics exporter, or audit cleanup task in the repository. Use `/api/health` for minimal service status and protect detailed health access. Portfolio backup export is user-triggered; it is not an automated database backup and excludes accounts, sessions, shares, and audit history.

The `npm run seed:demo` script connects to the configured MongoDB, deletes existing investment documents for the configured demo owner, inserts the demo snapshot, and upserts that owner's master data. Do not point it at a production database containing demo-owner records.

## 11. Maintenance and extension guide

### Add an instrument label

Use owner master data's instrument types; no code change is needed for a new label unless it requires new behavior. For new calculations or payout semantics, update the UI/domain model, tax mapping/engine if applicable, server validation/import normalization, backup compatibility as needed, and focused tests together. Do not assume all institutions/products share one convention.

### Add or change an API

Add the route to the responsible `server/routes/` module, use a strict schema from `server/services/schemas.js`, follow the established authentication/portfolio-context/write-access middleware order, and test ownership, validation, side effects, and transaction behavior. Add it to `docs/API_REFERENCE.md`. Keep admin export/share policies explicit.

### Add persisted fields or collections

The investment collection is flexible, but the API allowlist is not. Review Mongoose models, schemas/sanitizers, normalization, imports, backup parsing/serialization, admin exports, UI forms, and tests. Add indexes only when supported by a data-access/uniqueness requirement. No schema migration runner is present.

### Change financial logic

Keep actual recorded, derived, and estimated values distinct. Verify date boundaries, leap years, rounding, TDS assumptions, closure treatment, and event IDs. Add examples that test realistic outputs and cross-module behavior in `tests/fyTaxEngine.test.js`, `tests/interestPayoutSchedule.test.js`, `tests/salarySavings.test.js`, or adjacent focused suites. Update the financial limitations here and API/UI labels where outputs change.

### Package and code conventions

The codebase uses JavaScript ES modules, React JSX, and CSS. Runtime dependencies are Express, Mongoose, Zod, ExcelJS, Multer, CORS, Helmet, express-rate-limit, and dotenv; Vite/React and ESLint/test tools are development dependencies. Keep financial and ownership validation explicit, avoid trusting client owner IDs, and do not assume a read-check-write sequence is concurrency-safe.

## 12. Known implementation limitations to retain visibly

These are observed implementation constraints, not features to silently imply:

1. **Cash mutation guarantees:** investment create/update and renewal use MongoDB transactions with an owner-scoped mutation guard on the transactional write path. This does not create a separate event ledger; test/fallback paths without transaction support do not provide equivalent serialization. The reservation ledger is deferred.
2. **Tax simplification and schedule difference:** the engine estimates accrued interest with a fixed 10% estimated TDS and owner-configured rate. It does not implement full tax law; its payout-date model differs from dashboard payout schedules as described above.
3. **Financial-year query format:** `fy` is only checked for non-empty length. The parser takes the numeric first segment and otherwise falls back to the current calendar year; malformed values are not rejected as a strict `YYYY-YY` format.
4. **Transaction availability:** renewal/import/restore depend on a MongoDB transaction-capable topology. Startup does not preflight transaction support.
5. **Operational deployment:** the repository configures static Netlify frontend hosting and a GitHub Actions security/quality workflow. The current Render API deployment and its environment configuration are external to the repository; no automated production release or database-backup pipeline is defined here.

No separate product-owner rules document was found in the repository. Where financial product conventions are not explicit in stored fields or code, confirm the rule with the product owner rather than generalizing it to every bank.
