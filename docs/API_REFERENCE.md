# YieldFlow API Reference

This reference reflects the route handlers and Zod schemas in `server/routes/` and `server/services/schemas.js`. The API has no OpenAPI generator or version prefix.

- [Application and developer guide](./COMPLETE_APPLICATION_DOCUMENTATION.md)
- [Repository quick start](../README.md)

## Conventions and access

- Unless noted otherwise, private routes require the `yieldflow_session` cookie (or the configured `SERVER_SESSION_COOKIE_NAME`).
- `ownerUserId` is optional on owner-scoped routes. If supplied, it must resolve to a portfolio accessible to the signed-in user. A read-shared guest can read that portfolio but cannot write. Admin users can select portfolios available to their admin context.
- Route-specific Zod validation rejects unknown fields on strict schemas. Validation errors commonly use `{ "message": "Request validation failed", "requestId": "...", "issues": [{ "path": "...", "message": "..." }] }`.
- Errors are not completely uniform. Routes may return a simple `{message}` or additional `issues`, `rowErrors`, `sourcePortfolio`, or preview information. Unexpected exceptions are logged with a request ID and returned as a generic 500 response.
- When `SERVER_CSRF_STRICT_ORIGIN=true`, browser state-changing requests require an allowed `Origin` or `Referer`; the Google redirect callback has a special flow.
- Multipart workbook routes expect a file field named `file`. Upload size is limited by `SERVER_UPLOAD_MAX_MB`.

## Health and demo

| Method and route | Access, parameters, and validation | Success | Errors and side effects |
| --- | --- | --- | --- |
| `GET /api/health` | Public; no parameters. | `200` when MongoDB is connected, otherwise `503`; `{ ok, status, service, timestamp }`. | Read-only and intentionally minimal. |
| `GET /api/health/details` | Admin session or `SERVER_HEALTH_DETAIL_TOKEN` in `X-Health-Token` or `?token=`. Query is strict. | `200` when MongoDB is connected, otherwise `503`; adds uptime, environment, port, DB state/name/host, auth configuration flags, and collection names. | Unauthorized access returns `404` to hide the endpoint. |
| `GET /api/demo/portfolio` | Public when demo is enabled; demo rate limit applies. | `{ portfolio, deposits, masterData, salarySavings }`. | `404` when demo is disabled. Read-only snapshot. |
| `GET /api/demo/tax-estimation?fy=YYYY-YY` | Public when demo is enabled; optional non-empty `fy` of at most 12 characters; demo rate limit applies. | Tax estimate `{ fy, ownerWiseSummary, consolidatedPortfolioSummary }`. | Disabled demo returns `404`. The FY parser is not a strict label validator; see [known limitations](./COMPLETE_APPLICATION_DOCUMENTATION.md#12-known-implementation-limitations-to-retain-visibly). |

## Authentication

| Method and route | Request | Success | Errors and side effects |
| --- | --- | --- | --- |
| `GET /api/auth/session` | No body. Authentication is optional. | Unauthenticated: `{ authenticated: false }`. Authenticated: session response containing user, `accessiblePortfolios`, and `activePortfolioOwnerId`. | Reads the cookie session. |
| `POST /api/auth/google` | JSON `{ credential: "<Google ID token>" }`; strict schema. Auth rate limit. | Sets an HttpOnly session cookie and returns the authenticated session response. | Invalid schema: `400`; credential verification/upsert errors use the generic error handler. Calls Google's tokeninfo endpoint and creates/updates user/session data. |
| `POST /api/auth/google/redirect` | Google redirect form body with `credential` and optional `g_csrf_token`; schema allows Google's additional form fields. Auth rate limit. | `303` redirect to an allowed/fallback frontend URL after successful verification and cookie creation. | Missing/mismatched CSRF body/cookie token redirects without creating a session. |
| `POST /api/auth/logout` | No body; write rate limit. | Clears cookie and returns `{ ok: true }`. | Deletes the current session record if a valid session cookie is present. Authentication is not required to clear the cookie. |

## Portfolio routes

### Investments

| Method and route | Access, query, and body | Success | Errors and side effects |
| --- | --- | --- | --- |
| `GET /api/deposits?ownerUserId=<id>` | Authenticated; accessible portfolio context. | JSON array of normalized investments, canonicalized against master data. | Includes soft-deleted records; the client filters them for normal views. Read-only. |
| `POST /api/deposits?ownerUserId=<id>` | Owner or admin write access. JSON investment body described below. General write rate limit. | `201` normalized investment. | `400` validation/cash-integrity failure. Server assigns owner/actor IDs, strips client lineage/archive metadata, acquires the owner-scoped mutation guard, re-reads and validates the projected portfolio, and writes the investment and audit record inside a MongoDB transaction when connected. The transaction-backed guard serializes competing portfolio mutations. |
| `PUT /api/deposits/:id?ownerUserId=<id>` | Owner or admin write access. Strict partial investment body. | Updated normalized investment. | `400` validation/cash-integrity failure; `404` missing investment. Merges omitted fields with stored values and validates required principal/dates after merge. ID, parent lineage, serial number, ownership, and archive state cannot be changed here; an unchanged `isDeleted` echo is ignored. The route re-reads and validates the portfolio under the owner-scoped mutation guard and writes the update plus audit record in a MongoDB transaction when connected. |
| `POST /api/deposits/:id/renew?ownerUserId=<id>` | Owner or admin write access. `{ closedInvestment, successorInvestment, salaryAllocations? }`; both investment objects require finite positive principal, valid non-empty investment/maturity dates, maturity on or after investment, and all standard financial consistency checks. A salary allocation is `{ salarySavingId, amount }`. | `201` `{ parent, successor }`. | `400` invalid parent/successor/cash/salary assignment; `404` missing parent; `409` parent already closed or changed. Ownership comes from authenticated portfolio context; parent lineage is preserved from the stored parent and set by the server for the successor. Parent closure, successor creation, optional salary attribution, and corresponding audit entries are written in one MongoDB transaction. The route performs fast preflight checks, then re-reads the parent, portfolio and salary records after acquiring the owner-scoped mutation guard and repeats all state-dependent cash/link validations before writing inside the MongoDB transaction. |
| `POST /api/deposits/:id/archive?ownerUserId=<id>` | Owner or admin write access; no body. | Normalized archived investment (`isDeleted=true`, `deletedAt` set). Re-archiving returns the existing normalized document. | `404` missing; `409` if salary links or active child cash allocations depend on it. In a transaction-capable MongoDB deployment, the route acquires the owner-scoped mutation guard, rechecks both dependency types, and archives plus audits in the same transaction. Soft delete, not physical removal. |
| `DELETE /api/deposits/:id?ownerUserId=<id>` | Admin only; backup/restore rate limit. | `{ ok: true }`. | `404` missing; `409` when salary allocations still refer to the investment. Removes child cash allocations referencing the source, physically deletes the investment, and writes audit data inside a MongoDB transaction when connected. |

#### Investment request fields

The base write schema is strict. Its fields are:

`id`, `parentInvestmentId`, `srNo`, `bankName`, `branchCity`, `holderName`, `fundingSource`, `instrumentType`, `calculationFrequency`, `payoutMode`, `yearlyPayoutMonthDay`, `interestPayoutBeforeTds`, `interestPayoutAfterTds`, `interestPayoutSchedule`, `interestPayoutOverrides`, `accountNumber`, `tenureYears`, `tenureMonths`, `tenureDays`, `interestRate`, `principalAmount`, `investmentDate`, `maturityDate`, `closureDate`, `maturityBeforeTax`, `maturityAfterTax`, `totalInterestEarned`, `tdsPercent`, `tdsAmount`, `status`, `allocations`, `cashSettlements`, and `notes`.

Most text/numeric fields are optional at the schema level; numeric values must be finite when supplied. Create requires a positive `principalAmount` and valid `investmentDate` and `maturityDate`. Investment and maturity dates use `YYYY-MM-DD`; maturity cannot precede investment. Selected amounts cannot be negative, `tdsPercent` must be 0–100, and supplied net maturity/payout/override values cannot exceed gross values. `allocations` items are `{ eventId, amount }` with positive amount. `cashSettlements` items are `{ eventId, amount, settledAt? }` with positive amount. `interestPayoutOverrides` use key `first` or `final` with optional gross/net amounts.

The update is partial but the stored complete investment must still have valid positive principal and valid investment/maturity dates. Create/update schemas accept some ownership/archive metadata for compatibility, but sanitizers/route checks do not permit the client to set trusted owner or actor values. Create ignores `parentInvestmentId`; renewal is the lineage-creation route.

### Salary savings, master data, and tax

| Method and route | Access, query, and body | Success | Errors and side effects |
| --- | --- | --- | --- |
| `GET /api/salary-savings?ownerUserId=<id>` | Authenticated; accessible portfolio context. | Array of savings records enriched with investment labels and derived `unavailableAmount`, `investedAmount`, `historicalAmount`, and `remainingAmount`. | Read-shared access is allowed. |
| `POST /api/salary-savings?ownerUserId=<id>` | Owner or admin write access. JSON salary body; general write limit. | `201` normalized savings record. | `400` invalid allocation/target; `409` duplicate owner/month. Unexpected persistence failures use the generic request-ID `500` handler rather than being reported as client errors. Writes to separate salary collection. |
| `PUT /api/salary-savings/:id?ownerUserId=<id>` | Owner or admin write access. Same salary body. | Updated normalized record. | `400` invalid allocation/target; `404` missing; `409` duplicate owner/month. Unexpected persistence failures use the generic request-ID `500` handler rather than being reported as client errors. |
| `GET /api/master-data?ownerUserId=<id>` | Authenticated; accessible portfolio context. | Normalized `{ owners, institutions, instrumentTypes }`. | For the portfolio owner, creates an empty master record if none exists; a shared read does not create one. |
| `PUT /api/master-data?ownerUserId=<id>` | Owner or admin write access. JSON with optional `owners[]`, `institutions[]`, `instrumentTypes[]`; strict schema. Owner entries include `isHuf`, `age` (null for HUF), and `residentialStatus` (`resident`, `rnor`, or `non-resident`). General write limit. | Normalized master data plus `renameEffects`. | `400` when removing a referenced master value. Upserts master data, propagates renames, reconciles investment labels, and writes audit data; not a transaction. |
| `GET /api/tax-estimation?fy=YYYY-YY&ownerUserId=<id>` | Authenticated; accessible portfolio context. `fy` optional, non-empty if supplied, max 12 characters. | `{ fy, ownerWiseSummary, consolidatedPortfolioSummary }`; includes estimated interest paid/accrued and taxable interest. TDS and additional tax are not estimated by this endpoint. | Omits out-of-FY/insufficient-data investments. Uses the existing portfolio accrual model; invalid FY labels are not strictly rejected. |
| `POST /api/tax-calculation?fy=YYYY-YY&ownerName=<owner>&ownerUserId=<id>` | Authenticated; accessible portfolio context. Body requires `accountingBasis: "accrual" | "cash"`, optional `regime`, non-identifying `income`, `deductions`, and optional `hra`. Age, HUF selection, and residential tax status are read from the selected owner’s master profile. | Owner-specific FY interest breakdown plus the free-API result for old/new regimes; provisional results are allowed and visibly labelled. The result is treated as verified only when both the provider's calculation response and its `/version` entry mark the FY as verified. | Includes non-archived closed investments and FY-accrued interest on investments maturing after 31 March. The route checks the provider's `/version` response, but allows provisional/unverified rules so users can inspect the provider's result; the UI prominently warns against relying on it. The current provider integration supports Resident Individuals only; HUF, RNOR, and Non-Resident profiles are saved but tax calculation is blocked with an explicit unsupported-profile message. API tax is before TDS/TCS/advance-tax credits. Owner name is used only to select local portfolio records and is never sent to the provider. |

**Tax calculation integration notes**

- The calculation provider is the free LS Associates API at `https://ca.lsync.io/api/public/calc`. YieldFlow checks `GET /version` before calling `POST /income-tax`, but does not block a selected FY solely because its rules are provisional/unverified. The result must still match the requested FY and is labelled as provisional in the UI when not verified.
- The API receives only the selected FY, age, regime, numeric income/deduction/HRA values, and the aggregate FY interest amount. Residential status is restricted locally to resident individuals but is not sent as a separate provider field. It does not receive owner/holder names, PAN, account or certificate numbers, bank/branch names, investment IDs, or notes.
- Closed investments remain in the local FY interest calculation unless archived/deleted. Investments maturing after the selected FY contribute only the selected-FY accrual through 31 March, not the entire maturity proceeds or future interest. The user selects accrual or cash/receipt basis; use the accounting method regularly followed for the relevant income head. The 1961 Act's section 145 permitted cash or mercantile accounting for income from other sources, and the corresponding provision is section 276 in the 2025 Act.
- The provider may mark FY 2026-27 rules provisional. YieldFlow allows the calculation API request to proceed and displays the returned estimate with a prominent provisional/unverified warning whenever either the `/version` entry or calculation response does not verify the FY. Do not rely on such a result for filing, payment, or tax decisions.
- Actual rupee TDS and advance-tax credits are not supported by the provider request. User-entered credits are displayed separately and are not transmitted to the provider; a TDS percentage is never treated as rupee tax paid.

Salary request body:

```json
{
  "salaryMonth": "YYYY-MM",
  "amount": 50000,
  "unavailable": [{ "amount": 1000, "reason": "Expense" }],
  "investmentAllocations": [{ "investmentId": "investment-id", "amount": 10000 }],
  "notes": ""
}
```

`salaryMonth` must be a calendar month; amount and child amounts must be positive. The sum of unavailable and current allocations cannot exceed the monthly amount. Investment links must refer to available investments in the same owner portfolio; closed investments are history only. Across savings records, active salary links cannot exceed an investment's principal. A unique owner/month index also protects against duplicate months.

Master data bodies allow owners `{ id?, name, ownerType?, taxSlabRate?, aliases? }`, institutions `{ id?, name, branches?: [{ id?, name }] }`, and instrument types `{ id?, name }`. Names are required; the server normalizes/deduplicates. Owner type and slab values are not a full tax-law profile.

## Sharing and administration

| Method and route | Access, request, and success | Errors and side effects |
| --- | --- | --- |
| `GET /api/shares` | Authenticated regular user; no query. Returns `{ ownerShares, sharedWithMe }`. | Admin role is rejected by the regular-user guard. Reads active share records and related user display data. |
| `POST /api/shares` | Authenticated regular user; JSON `{ guestEmail }`; write limit. Returns `201` with share ID, owner/guest IDs, display name, permission `read`, and status `active`. | `400` invalid/self email; `404` guest has not signed in. Upserts the owner's read share and writes audit data. |
| `DELETE /api/shares/:id` | Authenticated regular user; owner of the share only; write limit. Returns `{ ok: true }`. | `404` missing/not owned. Deletes the share and writes audit data. |
| `GET /api/admin/export-data?ownerUserId=<id>` | Authenticated admin; optional accessible owner context. | `{ deposits: [...] }` using normalized investment documents. Writes an audit record and returns JSON; this is not the portfolio backup workbook. |

## Workbook import, backup, and restore

| Method and route | Access, request, and success | Errors and side effects |
| --- | --- | --- |
| `POST /api/investment-import?dryRun=true&ownerUserId=<id>` | Owner or admin write access; multipart field `file` must be `.xlsx`. `dryRun` is optional and defaults to true. Import rate limit. | `400` missing/wrong file or parse error. A dry-run response includes counts, `hasErrors`, row errors, preview rows and proposed master changes; semantic row errors are returned in the preview rather than blocking its `200`. |
| `POST /api/investment-import?dryRun=false&ownerUserId=<id>` | Same upload and access contract. | If validation has row errors, `422` with preview payload and no import. Otherwise `200` with imported count and master changes. The route re-reads the destination portfolio after acquiring the owner-scoped mutation guard and repeats duplicate-identity validation before inserting. Master-data upsert and investment insertion share a MongoDB transaction. |
| `GET /api/data-backup/export?ownerUserId=<id>` | Owner or admin write access; no body. | Encrypted `.yfb` attachment (`application/vnd.yieldflow.encrypted-backup`). Creates/reuses the owner's random AES-256-GCM data key, reads investments, savings, and master data, builds the internal `.xlsx`, then encrypts it. Portfolio data only; no users, sessions, shares, or audit history. Requires valid `SERVER_BACKUP_MASTER_KEY`. |
| `POST /api/data-backup/preview?ownerUserId=<id>` | Owner or admin write access; multipart field `file` accepts encrypted `.yfb` or legacy plaintext `.xlsx`; import rate limit. | `200` validation/preview payload including source and destination identity even when semantic `hasErrors` is true. `400` for missing/wrong file, decryption failure, or parse exception; `403` when a non-admin attempts to decrypt another owner's encrypted backup. Does not restore. |
| `POST /api/data-backup/restore?ownerUserId=<id>` | Owner or admin write access; multipart field `file` accepts encrypted `.yfb` or legacy plaintext `.xlsx`; optional multipart `confirmSourceIdentity=true`; backup/restore rate limit. | `400` for decryption/parse/blocking validation issues; `403` when a non-admin attempts cross-owner encrypted restore; `409` if source identity differs/is unknown and confirmation is absent. Success returns message and summary. Decrypts and validates before transactionally replacing destination investments, salary savings, and master data and writing an audit record. |

New exports are encrypted `.yfb` envelopes using a random AES-256-GCM data key per portfolio owner. MongoDB stores the wrapped data key in `backupEncryptionKeys`; the backend master key is configured as the base64-encoded 32-byte `SERVER_BACKUP_MASTER_KEY` environment secret. The key is generated automatically on first backup. Existing plaintext `.xlsx` backups remain restorable. Master-key rotation is not implemented; see the application guide for key-loss and future-enhancement notes. The import sheet and required columns are defined in `shared/investmentImport.js`. Backup workbook version 3 is written; versions 1, 2, and 3 are accepted. Version 1 without a salary sheet can preserve existing destination salary data if its references validate. Backup row owner IDs are not authoritative: restore ownership is taken from the authenticated portfolio context. Review the preview before restore; cash-integrity violations block restore.

## Common status codes

| Status | Typical causes |
| --- | --- |
| `400` | Zod validation, invalid workbook, financial/cash validation, invalid business-rule input |
| `401` | Missing/invalid session for a protected route |
| `403` | Portfolio inaccessible, read-only write attempt, role restriction, or rejected request origin |
| `404` | Missing record, hidden detailed health/demo route, or unsupported resource |
| `409` | Duplicate/closed renewal conflict, dependent archive/delete, or backup source confirmation required |
| `422` | Confirmed import requested with row validation errors |
| `429` | Route-class rate limit exceeded |
| `500` | Unexpected server error; response is generic and includes a request ID |


### Senior Citizens' Savings Scheme (SCSS) interest model

Investments whose instrument type is SCSS / Senior Citizens Savings Scheme use a dedicated calendar-quarter calculation. Interest is simple (no compounding of unclaimed quarterly interest), prorated for a partial quarter using actual days in that calendar quarter, and rounded to the nearest rupee per quarterly period. Accrued interest is attributed to the quarter-end financial year. Cash interest is attributed to the financial year of the scheduled first weekday after quarter-end; the model adjusts for weekends but does not have an Indian bank/post-office holiday calendar, so actual credit dates may differ on public holidays. For a maturity-period stub, the model attributes payment to the maturity date. Premature-closure penalties and scheme-rate adjustments after maturity are not calculated; use actual account statements for those cases.
