# YieldFlow Security Audit

## Scope

This audit covers the Express API, Mongoose models and routes, React frontend, Excel/backup import/export, authentication, authorization, financial operations, configuration, dependencies, deployment assumptions, and automated tests.

## Risk summary

| Severity | Identified issue | Status |
|---|---|---|
| High | Admin access could persist after removal from the server allowlist | Fixed |
| High | Cross-user portfolio access was possible if a caller supplied an accessible-looking portfolio ID outside the authorized set | Verified and protected by server-side portfolio resolution |
| High | OAuth verification did not enforce issuer, expiry, subject, or upstream timeout consistently | Fixed |
| High | Financial create/update operations used read-check-write sequences without database transactions | Fixed for MongoDB deployments |
| High | Permanent deletion and dependent cleanup could be partially committed | Fixed for MongoDB deployments |
| Medium | Workbook parsing trusted names and did not validate ZIP signatures or worksheet dimensions | Fixed |
| Medium | Exported string cells could begin with spreadsheet formula prefixes | Fixed |
| Medium | Backup restoration could retain snapshot actor IDs | Fixed |
| Medium | Production could start with a weak session secret or insecure cookie configuration | Fixed |
| Medium | Session role and cookie configuration needed stricter revocation and production handling | Fixed |
| Medium | Dependency audit reported ExcelJS transitive ZIP issues and MongoDB driver advisories | Partially remediated; residual documented below |
| Low | React lint effects reset state synchronously | Fixed |

## Findings and fixes

### Authentication and sessions

- Admin role resolution now derives from `SERVER_ADMIN_EMAILS` and no longer trusts a stored `admin` role. Sessions for users removed from the allowlist resolve as normal users on the next request.
- Google credential verification now requires a recognized issuer, matching audience, finite future expiry, subject, and verified email. Upstream token verification has a 5-second timeout.
- Session secrets require at least 32 characters in production.
- Production requires secure cookies. Production cookie names are upgraded to the `__Host-` prefix.
- Session lookup rejects malformed cookie values and removes expired or orphaned sessions.
- MongoDB session documents use a TTL index for expired-session cleanup.
- Logout deletes the hashed server session and clears the session cookie.

Relevant files:
- `server/index.js`
- `server/services/core.js`
- `server/models/index.js`
- `server/routes/auth.js`

### Portfolio isolation

- Portfolio switching is resolved from the authenticated user's owned or read-shared portfolios; an arbitrary owner ID is rejected.
- Portfolio writes require owner access, except explicitly authorized admin access to the selected portfolio.
- Shared portfolios remain read-only.
- Create/update, import, and restore operations replace ownership fields with server-side authenticated owner and actor IDs.
- Backup restore no longer trusts snapshot `ownerUserId`, `createdByUserId`, or `updatedByUserId`.
- API body and parameter schemas use strict Zod validation; protected ownership fields are stripped or rejected.

Relevant files:
- `server/services/core.js`
- `server/services/schemas.js`
- `server/routes/portfolio.js`
- `server/routes/investments.js`
- `server/routes/sharing.js`
- `server/routes/backup.js`
- `server/routes/investmentImport.js`

### Financial integrity

- Deposit create and ordinary update operations re-read and revalidate portfolio cash inside MongoDB transactions when MongoDB is connected.
- Renewal already uses a MongoDB transaction and conditional closure of the parent; conditional writes and transaction sessions remain enforced.
- Salary create and update operations use transactions and validators when MongoDB is connected.
- Permanent deletion rechecks salary links and performs dependent funding cleanup, deletion, and audit logging in a MongoDB transaction.
- Backup restore remains a transaction for deleting and replacing portfolio records and master data.
- Existing no-database test behavior remains available for isolated unit tests; production startup requires MongoDB configuration.

The transaction implementation does not assume that transactions alone prevent every write skew. Conditional parent closure and server-side revalidation remain required.

### Workbook and upload security

- Workbook uploads are limited to 5 MB by Multer.
- Parsers validate ZIP signatures, worksheet count, row count, and column count.
- Backup and import routes validate extension and supported MIME types.
- Malformed workbooks return generic parser errors.
- Spreadsheet exports prefix string values beginning with `=`, `+`, `-`, or `@` with an apostrophe.
- Existing backup versions 1, 2, and 3 and the current import sheet format remain supported.

Relevant files:
- `server/index.js`
- `server/services/workbooks.js`
- `server/routes/backup.js`
- `server/routes/investmentImport.js`

### HTTP and configuration hardening

- Production requires explicit CORS origins.
- State-changing requests require strict allowed-origin metadata.
- Helmet headers and CSP remain enabled.
- Secure cookies and production secret strength are enforced.
- Public health output remains minimal; detailed health requires a configured token or protected access.
- Demo mode remains disabled by default in production.
- Request IDs are attached to errors and security warnings.

### Dependency and CI/CD

- `npm audit fix` applied non-breaking updates.
- Added a GitHub Actions security and quality workflow for:
  - npm lockfile installation
  - ESLint
  - test suite
  - production build
  - npm audit
  - CodeQL analysis
- Third-party actions are pinned to immutable commit SHAs.

## Security tests

Existing and updated tests cover:
- Public and detailed health exposure
- Missing and untrusted Origin metadata
- Strict auth payload validation
- Authentication rate limiting
- Weak production session secrets
- Malformed cookies
- Production startup origin requirements
- Cross-portfolio backup sandbox isolation
- Backup ownership and cash validation
- Partial update ownership-field rejection
- Portfolio-wide cash capacity
- Read-only and unauthorized access patterns
- Salary target and investment allocation limits
- Renewal and permanent deletion linked-record behavior

Test and lint commands:
- `npm test`
- `npm run lint`
- `npm run build`
- `npm audit --omit=dev`

## Verification status

At the time of this audit:
- `npm run lint` passes.
- `npm run build` passes.
- `npm test` passes 97 tests, with 1 environment-dependent import test skipped.
- `npm audit fix` removed MongoDB-driver findings but left 7 transitive ExcelJS ZIP/archive findings.

## Residual risks and infrastructure requirements

1. MongoDB must run a replica set or sharded cluster supporting transactions for all financial atomicity guarantees.
2. Google OAuth should migrate from `tokeninfo` to server-side JWT signature verification with Google key rotation if stronger offline validation is required.
3. Distributed rate limiting is not implemented. Multiple API instances require a shared Redis-compatible store.
4. ExcelJS currently brings transitive `glob`, `archiver`, `zip-stream`, and `unzipper` findings. Do not use `npm audit fix --force`, which can downgrade ExcelJS incompatibly. The maintained ExcelJS 4.x dependency should be reassessed in a follow-up package update.
5. Secret values and production environment variables must be supplied through the Netlify/server host secret store, never committed.
6. Reverse-proxy trust must be enabled only for the actual proxy; invalid proxy trust can permit IP spoofing in rate limits.

## Migration and deployment notes

No destructive database migration was performed.

- Existing investment, salary, sharing, and backup data remain compatible.
- Session TTL cleanup uses the `expiresAt` TTL index.
- Existing sessions remain valid only until the new role and expiry checks accept them.
- Existing Excel and backup formats remain supported.
- Do not remove data for allowlisted users to revoke admin access; remove their email from `SERVER_ADMIN_EMAILS` and rotate session secrets if immediate revocation of all sessions is operationally required.

## Production security checklist

- Set `NODE_ENV=production`.
- Set `SERVER_MONGO_URI` to a replica-set/transaction-enabled MongoDB deployment.
- Set a randomly generated `SERVER_SESSION_SECRET` of at least 32 characters.
- Set `SERVER_COOKIE_SECURE=true`.
- Set `SERVER_ALLOWED_ORIGINS` to the exact frontend origins.
- Set `SERVER_ADMIN_EMAILS` to only authoritative administrator addresses.
- Set `SERVER_DEMO_ENABLED=false` unless demo isolation is explicitly required.
- Set `SERVER_TRUST_PROXY` only when running behind an approved reverse proxy.
- Set `SERVER_HEALTH_DETAIL_TOKEN` to a secret and restrict access to detail health.
- Configure HTTPS and verify the `__Host-` session cookie is issued with Secure, HttpOnly, SameSite, and Path=/.
- Run migrations/backups before any schema or index changes.
- Rotate OAuth credentials and session secrets if exposure is suspected.
