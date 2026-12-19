import test from 'node:test'
import assert from 'node:assert/strict'

import { applyResearchScope, buildResearchDepositFilter, buildResearchPortfolioSummary, containResearchReply, normalizeResearchMarkdown } from '../server/routes/ai.js'

test('supports market research with an empty portfolio', () => {
  const summary = buildResearchPortfolioSummary([], '2026-12-19')

  assert.equal(summary.recordsAnalyzed, 0)
  assert.equal(summary.totalPrincipalAmount, 0)
  assert.equal(summary.weightedAverageAnnualInterestRatePercent, null)
  assert.deepEqual(summary.upcomingMaturityLadder, [])
  assert.deepEqual(summary.instrumentBreakdown, [])
})

test('builds a compact maturity and concentration summary without raw/private fields', () => {
  const deposits = [
    {
      instrumentType: 'Bank FD',
      principalAmount: 100000,
      interestRate: 7.1,
      maturityDate: '2027-01-15',
      status: 'Active',
      payoutMode: 'Cumulative',
      tdsPercent: 10,
      accountNumber: 'MUST_NOT_BE_INCLUDED',
      holderName: 'MUST_NOT_BE_INCLUDED',
      notes: 'MUST_NOT_BE_INCLUDED',
    },
    {
      instrumentType: 'SCSS',
      principalAmount: 200000,
      interestRate: 8.2,
      maturityDate: '2027-02-15',
      status: 'Active',
    },
  ]

  const summary = buildResearchPortfolioSummary(deposits, '2026-12-19')

  assert.equal(summary.recordsAnalyzed, 2)
  assert.equal(summary.totalPrincipalAmount, 300000)
  assert.equal(summary.weightedAverageAnnualInterestRatePercent, 7.83)
  assert.equal(summary.illustrativeAnnualizedInterestPotential, 23500)
  assert.match(summary.illustrativeAnnualizedInterestPotentialNote, /not FY-specific accrued\/received interest, taxable income, or a tax estimate/)
  assert.deepEqual(summary.upcomingMaturityLadder, [
    { month: '2027-01', holdingCount: 1, principalAmount: 100000 },
    { month: '2027-02', holdingCount: 1, principalAmount: 200000 },
  ])
  assert.equal(summary.instrumentBreakdown.length, 2)

  const serialized = JSON.stringify(summary)
  assert.equal(serialized.includes('MUST_NOT_BE_INCLUDED'), false)
  assert.equal(serialized.includes('accountNumber'), false)
  assert.equal(serialized.includes('holderName'), false)
  assert.equal(serialized.includes('notes'), false)
  assert.equal(serialized.includes('investmentDate'), false)
})

test('bounds maturity buckets, instrument categories, and representative holdings', () => {
  const deposits = Array.from({ length: 30 }, (_, index) => {
    const year = 2028 + Math.floor(index / 12)
    const month = String((index % 12) + 1).padStart(2, '0')
    return {
      instrumentType: `Instrument-${index}`,
      principalAmount: 1000 + index,
      interestRate: 6 + index / 10,
      maturityDate: `${year}-${month}-15`,
    }
  })

  const summary = buildResearchPortfolioSummary(deposits)

  assert.equal(summary.upcomingMaturityLadder.length, 19)
  assert.equal(summary.upcomingMaturityLadder.at(-1).month, 'Later upcoming maturities (combined)')
  assert.equal(summary.instrumentBreakdown.length, 13)
  assert.equal(summary.largestHoldings.length, 8)
  assert.equal(summary.upcomingMaturityLadder.reduce((sum, item) => sum + item.holdingCount, 0), 30)
})

test('handles invalid dates and non-numeric values safely', () => {
  const summary = buildResearchPortfolioSummary([{
    instrumentType: 'Unknown',
    principalAmount: 'not-a-number',
    interestRate: null,
    maturityDate: 'not-a-date',
  }])

  assert.equal(summary.totalPrincipalAmount, 0)
  assert.equal(summary.weightedAverageAnnualInterestRatePercent, null)
  assert.equal(summary.holdingsWithoutMaturityDate, 1)
  assert.deepEqual(summary.upcomingMaturityLadder, [])
})


test('separates future maturities from past-due and closed holdings', () => {
  const summary = buildResearchPortfolioSummary([
    {
      instrumentType: 'Bank FD',
      principalAmount: 100000,
      interestRate: 7,
      maturityDate: '2026-12-18',
      status: 'Active',
    },
    {
      instrumentType: 'Bank FD',
      principalAmount: 200000,
      interestRate: 7.2,
      maturityDate: '2027-02-10',
      status: 'Active',
    },
    {
      instrumentType: 'SCSS',
      principalAmount: 150000,
      interestRate: 8.2,
      maturityDate: '2027-01-01',
      closureDate: '2026-08-01',
      status: 'Closed',
    },
  ], '2026-12-19')

  assert.equal(summary.asOfDate, '2026-12-19')
  assert.deepEqual(summary.upcomingMaturityLadder, [
    { month: '2027-02', holdingCount: 1, principalAmount: 200000 },
  ])
  assert.deepEqual(summary.pastMaturityNotMarkedClosed, {
    holdingCount: 1,
    principalAmount: 100000,
  })
  assert.deepEqual(summary.closedHoldings, {
    holdingCount: 1,
    principalAmount: 150000,
  })
  assert.equal(summary.activeHoldingsCount, 2)
  assert.equal(summary.holdingsWithoutMaturityDate, 0)
})


test('scopes AI research database query to the selected holder when supplied', () => {
  assert.deepEqual(
    buildResearchDepositFilter('portfolio-owner-1', '  Priya Shah  '),
    {
      ownerUserId: 'portfolio-owner-1',
      isDeleted: { $ne: true },
      holderName: 'Priya Shah',
    },
  )
})

test('keeps whole-portfolio AI research when no holder filter is selected', () => {
  assert.deepEqual(
    buildResearchDepositFilter('portfolio-owner-1'),
    {
      ownerUserId: 'portfolio-owner-1',
      isDeleted: { $ne: true },
    },
  )
})


test('explicitly excludes closed investments before any AI summary aggregation', () => {
  const deposits = [
    { instrumentType: 'Bank FD', principalAmount: 100000, interestRate: 7, status: 'Active' },
    { instrumentType: 'SCSS', principalAmount: 500000, interestRate: 8, status: 'Closed' },
    { instrumentType: 'NSC', principalAmount: 250000, interestRate: 7.7, closureDate: '2026-01-01' },
  ]

  const scoped = applyResearchScope(deposits, 'Review my portfolio but do not include closed investments.')
  assert.equal(scoped.length, 1)
  assert.equal(scoped[0].instrumentType, 'Bank FD')

  const summary = buildResearchPortfolioSummary(scoped, '2026-12-19')
  assert.equal(summary.recordsAnalyzed, 1)
  assert.equal(summary.totalPrincipalAmount, 100000)
  assert.equal(JSON.stringify(summary).includes('SCSS'), false)
  assert.equal(JSON.stringify(summary).includes('NSC'), false)
})

test('does not apply closed-investment exclusion unless requested', () => {
  const deposits = [
    { instrumentType: 'Bank FD', principalAmount: 100000, status: 'Active' },
    { instrumentType: 'SCSS', principalAmount: 500000, status: 'Closed' },
  ]
  assert.equal(applyResearchScope(deposits, 'Review my portfolio.').length, 2)
})

test('normalizes inline AI headings and list items into readable Markdown blocks', () => {
  const reply = '### FY 2026-27 tax estimate - **Conclusion:** Cannot calculate liability. ## What can be estimated - **Illustrative annualized interest potential:** ₹5,000 - *Assumption:* full-year rate. ## Next step - Obtain statements.'
  const normalized = normalizeResearchMarkdown(reply)

  assert.match(normalized, /### FY 2026-27 tax estimate\n\n- \*\*Conclusion:/)
  assert.match(normalized, /## What can be estimated\n\n- \*\*Illustrative annualized interest potential:/)
  assert.match(normalized, /## Next step\n\n- Obtain statements\./)
})

test('closed investments are separated from current portfolio exposure aggregates', () => {
  const summary = buildResearchPortfolioSummary([
    { instrumentType: 'Bank FD', principalAmount: 100000, interestRate: 7, status: 'Active' },
    { instrumentType: 'Bank FD', principalAmount: 200000, interestRate: 7.2, status: 'Active' },
    { instrumentType: 'SCSS', principalAmount: 150000, interestRate: 8.2, status: 'Closed', closureDate: '2026-08-01' },
  ], '2026-12-19')

  assert.equal(summary.recordsAnalyzed, 2)
  assert.equal(summary.historicalRecordsAnalyzed, 1)
  assert.equal(summary.totalPrincipalAmount, 300000)
  assert.equal(summary.weightedAverageAnnualInterestRatePercent, 7.13)
  assert.deepEqual(summary.instrumentBreakdown, [
    { instrumentType: 'Bank FD', holdingCount: 2, principalAmount: 300000 },
  ])
  assert.deepEqual(summary.largestHoldings.map((item) => item.instrumentType), ['Bank FD', 'Bank FD'])
})

test('contains model output to a strict maximum word count', () => {
  const reply = Array.from({ length: 400 }, (_, index) => `word${index}`).join(' ')
  const contained = containResearchReply(reply, 350)
  assert.equal(contained.split(/\s+/).length, 351) // 350 words plus truncation marker
  assert.ok(contained.endsWith('…'))
})
