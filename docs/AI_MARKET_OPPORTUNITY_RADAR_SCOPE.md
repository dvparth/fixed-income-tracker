# AI Market Opportunity Radar

## Program scope and implementation instructions

### 1. Purpose

Build a market research feature for YieldFlow that surfaces currently published, verified fixed-income offers and compares them with investments approaching maturity.

The feature is intended to help a user discover and investigate relevant offers. It must not make investment decisions, promise returns, provide personalized financial or tax advice, or execute transactions.

### 2. Product context

YieldFlow records fixed-income investments, payout schedules, and maturity events, but it does not connect to banks or provide external market data. See the [product README](../README.md) and [application guide](./COMPLETE_APPLICATION_DOCUMENTATION.md).

The initial product question is:

> Given the user's existing fixed-income portfolio and upcoming maturities, which currently verified government securities, bank fixed deposits, and highly rated corporate bonds are worth investigating, what are their material trade-offs, and where can the user verify each fact?

“Currently published” must always be qualified by the source, effective date, and verification time. An offer available today may not be available when an investment matures.

### 3. Product principles

1. Market facts come from verified source records, never from model memory or generated text.
2. Every offer has traceable provenance and a visible freshness state.
3. Compare products only when their material terms are sufficiently comparable.
4. Let the user supply relevance criteria; do not declare a universal “best” product.
5. AI explains sourced results; deterministic application logic filters, ranks, and calculates.
6. No automated investment actions, renewals, transfers, or product applications.
7. Fail visibly when market data is unavailable, stale, conflicting, or unverified.

### 4. Goals

- Help users research fixed-income offers relevant to upcoming maturities.
- Make source, rate, effective date, eligibility, and material product conditions easy to inspect.
- Identify meaningful published-rate changes and comparable alternatives.
- Explain comparison results in plain language without inventing facts.
- Provide auditable market data that can be corrected and refreshed.

### 5. Non-goals

- Personalized investment, legal, or tax advice.
- Guarantees of rates, returns, eligibility, or product availability.
- Automatic investment execution or bank account connectivity.
- AI-generated market rates, product terms, rankings, or risk ratings.
- Precise maturity-value calculations where the issuer's calculation method is not validated.
- Tax optimization using YieldFlow's simplified tax estimate.

### 6. Users and primary journey

**Primary user:** an authenticated portfolio owner researching alternatives for an investment approaching maturity.

1. The user opens an upcoming maturity or chooses a comparison horizon.
2. The user selects a desired term and any relevant eligibility criteria.
3. YieldFlow retrieves market records that are verified, fresh, and comparable.
4. YieldFlow displays a comparison with source links, dates, terms, and caveats.
5. The user may request an AI explanation of the displayed comparison.
6. The user verifies details with the issuer and independently decides what to do.

Read-shared portfolio access does not imply consent to send portfolio context to an external AI service. AI explanations for shared portfolios must be disabled unless the portfolio owner has explicitly permitted this processing.

### 7. Initial release scope

#### In scope

- Government securities: Treasury Bills, Government of India dated securities, and State Development Loans, with coupon and yield measures kept distinct.
- Bank fixed deposits from a limited, approved set of scheduled commercial banks and small finance banks, with tenure, payout, eligibility, premature-withdrawal and deposit-insurance facts recorded where verified.
- Corporate bonds restricted to records with a named rating agency and qualifying long-term ratings from AAA to AA- or short-term A1+, while clearly explaining that ratings are opinions and do not eliminate default or liquidity risk.
- A controlled, admin-reviewed data-entry or upload workflow with provenance, version history, and explicit verification status.
- Comparisons associated with upcoming maturities and user-selected investment horizons.
- A comparison view that distinguishes published offers from observed trades/reference yields, and published rates, coupons, discount yields and yields to maturity rather than treating them as equivalent.
- Optional AI explanations based only on fresh, verified records selected by deterministic application logic.
- Administrative review, correction, superseding, withdrawal and deactivation of market records.

#### Later phases, subject to separate source and comparison design

- Government small-savings products using official government publications.
- Automated source ingestion and rate-change alerts after source formats, freshness checks and operational ownership are proven reliable.

Do not widen the corporate-bond universe beyond the stated rating filters until credit risk, secondary-market pricing, liquidity, data licensing, and comparison methodology have been separately assessed.

### 8. Market data requirements

Each market record must preserve:

- Institution and product identifier.
- Product category and customer category, if applicable.
- Tenure or tenure band.
- Published annual rate and explicit rate type: published FD rate, coupon, yield to maturity, or discount yield.
- Payout or compounding description, if provided by the source.
- Minimum and maximum investment amount, if provided.
- Eligibility and special-rate conditions.
- Premature withdrawal or lock-in information, if provided.
- Source name and exact URL.
- Source effective date and retrieval/verification timestamp.
- Verification status and reviewer or ingestion process.
- Record version, active/superseded state, and expiry where known.

#### Source policy

- Prefer primary sources, such as an institution's official published-rate page or an official government publication.
- Record the exact source URL and the date the source says the rate takes effect.
- Do not silently substitute third-party comparison sites when a primary source is unavailable.
- Unavailable, ambiguous, or conflicting terms must be marked for review, not inferred by AI.
- Apply category-specific freshness windows: initially 2 calendar days for government securities and corporate bonds, and 14 calendar days for bank FD rate cards. These are operational defaults, not claims about how often an issuer changes its rates; stale records are excluded from current-opportunity results.
- Do not assume a source offers an API or stable page format. Automated ingestion must detect format changes and stop publishing affected records until reviewed.

For the MVP, reviewed manual entry or controlled upload is acceptable if automated collection is not reliable. Every update must retain the previous version and its provenance.



### Source discovery for the next ingestion phase

The initial source review identifies these official starting points; it does not yet establish permission for automated polling or a stable public API contract:

- **Government securities and SDL reference data:** [RBI Database on Indian Economy (DBIE)](https://data.rbi.org.in/DBIE/#/dbie/home), particularly Statistics → Financial Market → Government Securities Market. RBI documents downloadable time-series data, but some published series are low-frequency and should not be mistaken for executable live offers.
- **Government-security and corporate-bond exchange reports:** [NSE Debt All Reports](https://www.nseindia.in/all-reports-debt) publishes daily debt-segment reports, including government-security reports, corporate-bond bhavcopies, security masters, and security-wise trade data. The exact report schema, download endpoints, usage terms, and freshness behavior must be confirmed before building an automated connector.
- **Exchange source directory:** [SEBI's Corporate Bonds curation page](https://www.sebi.gov.in/curation/corporate_bonds.html) points to NSE and BSE sources for live corporate-bond trading, daily reports, security-wise data, listed-bond information, and trade repositories.
- **Bank FD rates:** use each bank's own current rate card and product terms as the primary source. There is no single bank-wide official FD-rate feed established in this source review.
- **Deposit-insurance facts:** [DICGC's guide to deposit insurance](https://www.dicgc.org.in/guide-to-deposit-insurance) is the authoritative reference for insured deposit categories, limits, and aggregation rules. Store or display the rule version/date and re-check it periodically rather than relying on model memory.
- **Corporate credit ratings:** use the named rating agency's latest rating rationale and surveillance action, plus issuer disclosures. Exchange-traded price/yield data alone does not establish that a bond meets the product's rating filter.

A connector must preserve source URLs, report date, retrieval time, instrument identifiers (such as ISIN), rate/yield measure, and the original file or response hash. It must reject stale, malformed, incomplete, or withdrawn records and retain a human-review state for issuer terms and ratings. Exchange trading records are not themselves an offer to buy at that yield.

### Current implementation boundary

The current implementation stores reviewed records in the `marketOpportunities` collection. An administrator enters and reviews records in the dashboard's Market Opportunity Catalogue (backed by `POST /api/admin/market-opportunities`); a record appears to users only when its verification status is `verified`, its status is `active`, its source URL is HTTPS, its effective/expiry dates are valid, and its category-specific freshness window has not elapsed. `GET /api/market-opportunities` returns only eligible current records. Creating a new version can supersede an earlier record with the same product key.

This is a controlled catalogue, not an automatic market-data feed. No bank, exchange, rating-agency or government website is currently scraped or polled by the application. The AI model is not a search engine: it explains only the verified records supplied by YieldFlow. Until a source connector or reviewed record-entry process populates the catalogue, the correct user-facing result is that no current verified opportunities are available—not invented market rates.

Initial freshness defaults are 2 days for government securities, 14 days for bank FD rate cards, and 2 days for corporate bonds. These values are deliberately conservative operational gates and should be reviewed with source owners before production use.

### 9. Comparison rules

The application must select comparable records and calculate differences; the AI model must not perform these tasks.

- Match the user's selected term against published tenure bands using an approved, documented tolerance.
- Match payout or compounding structure where known and material.
- Apply eligibility filters only when the required information is available and appropriate to collect. Otherwise, label eligibility as unconfirmed or omit the offer.
- Compare gross published annual rates only when the rate basis and product terms are sufficiently comparable.
- Show differences in percentage points or basis points only for valid matches.
- Do not calculate precise maturity proceeds unless the product formula is validated and the assumptions are visible.
- Do not silently widen matching criteria to produce more results.
- If no fresh, comparable offer exists, state that no suitable match was found.
- Order results using transparent, deterministic criteria, including user-selected term and eligibility filters. Do not rank solely on headline rate.

### 10. AI responsibilities and constraints

AI may:

- Explain why a verified offer matches the user's selected criteria.
- Summarize differences among verified records supplied to it, while preserving each record's rate type.
- Explain terms, source dates, ratings, and caveats already present in those records.
- Discuss portfolio maturity and concentration context without generating a buy/sell instruction.
- Answer follow-up questions using only supplied market facts and source links.

AI must not:

- Search the open web or claim to know current rates from model memory.
- Add unsupported rates, dates, eligibility, guarantees, or source citations.
- Produce an opaque suitability score or tell the user what to buy.
- Replace deterministic comparison or tax calculations.

For AI explanations:

- Call the existing AI Execution Platform from the YieldFlow server only; do not expose its consumer key in the browser.
- Do not modify the `ai-execution-platform` repository as part of this program.
- Send only the minimum context needed. Exclude account numbers, credentials, session data, and unnecessary personal details.
- Reference supplied market-record identifiers and source links.
- Validate structured output before display. If AI output is invalid or unavailable, retain the sourced comparison table and clearly omit the explanation.
- Apply authentication, portfolio access checks, explicit opt-in, request limits, and cost controls.

### 11. Functional requirements and acceptance criteria

#### FR-1: View market offers for an upcoming maturity

- The owner can request a comparison for a selected maturity, term, and supported eligibility profile.
- Only records passing freshness, verification, and comparability checks appear as current comparable offers.
- Every displayed offer includes its published rate, material conditions, source link, effective date, and verification time.
- Stale, unverified, or conflicting records are not presented as current verified opportunities.
- A no-match state explains that there are no suitable verified offers, rather than substituting non-comparable products.

#### FR-2: Explain a comparison with AI

- The user explicitly requests an AI explanation.
- AI receives only selected, verified market records and minimal comparison context.
- The explanation cites supplied record IDs or source links and cannot add unsupported market facts.
- Invalid AI output or provider failure does not block the sourced comparison.
- AI content is labelled as informational, not personalized investment or tax advice.

#### FR-3: Maintain market records

- Authorized operators can add, verify, supersede, and deactivate records.
- Required provenance and effective-date fields are enforced.
- Updating a record preserves its prior version.
- Unverified records cannot appear in current-opportunity results.
- Ingestion or source errors are visible and do not silently fall back to stale or fabricated data.

#### FR-4: Enforce access and privacy

- Server-side authorization is applied before retrieving portfolio-specific maturity information.
- AI use is opt-in and follows the portfolio owner's disclosure preference.
- Shared-portfolio guests cannot initiate AI processing unless owner permission allows it.
- The AI-platform credential is held server-side only.
- Requests are bounded, authenticated, and subject to rate and cost controls.

### 12. Delivery phases

#### Phase 0: Discovery and source approval

- Approve the initial institutions and primary source pages.
- Decide who verifies and updates records.
- Set source-specific freshness thresholds.
- Approve tenure tolerance, eligibility filters, and payout comparability rules.
- Confirm privacy, consent, shared-portfolio, and legal-review requirements.

#### Phase 1: Verified opportunity catalogue

- Implement versioned market records, provenance, category-specific freshness, and review states for government securities, bank FDs, and the constrained corporate-bond set.
- Start with a limited set of official sources and controlled admin-reviewed entry; do not scrape sources until their terms and formats are approved.
- Confirm source quality and operational ownership before presenting records as current.

#### Phase 2: Maturity-linked comparisons

- Add the comparison view for upcoming maturities.
- Implement and test deterministic matching and rate-difference calculations.
- Add stale, no-match, ineligible, and conflicting-data states.

#### Phase 3: AI explanations

- Add opt-in explanations using only records already selected by the comparison service.
- Validate output and source references.
- Add data minimization, rate limits, cost controls, and graceful degradation.

#### Phase 4: Expand coverage

- Add reliable source connectors and automated refresh only after source terms, stable formats, licensing and failure handling are approved.
- Assess any new product category independently.
- Add alerts only after source freshness and operational ownership are demonstrated.

### 13. Success measures

- Share of displayed offers with complete, verifiable provenance.
- Market-record freshness, correction rate, and source failure rate.
- Share of comparison results passing defined like-for-like checks.
- User engagement with source links and maturity comparisons.
- User-reported usefulness, measured separately from investment outcomes.
- AI explanation failure, unsupported-claim, and opt-out rates.
- No unauthorized portfolio disclosure or automated investment action.

### 14. Decisions required before implementation

1. Which institutions and official sources are approved for the first release?
2. Who owns review and updates, and how frequently will each source be checked?
3. What tenure tolerance and payout rules define a comparable offer?
4. Which eligibility information may be collected, and how are unknown eligibility cases handled?
5. What freshness threshold suppresses an offer from current comparisons?
6. Is AI processing permitted for a shared portfolio only after explicit owner consent?
7. Who approves legal, privacy, and user-facing financial disclosures?
