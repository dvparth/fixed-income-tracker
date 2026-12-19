import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculateFinancialYearInterestAccruals,
  estimateInvestmentTaxView,
  generateOwnerWiseFYTaxSummary,
  normalizeInterestAccrualConfig,
  parseFinancialYearLabel,
} from '../shared/fyTaxEngine.js'

test('Simple + At maturity normalizes to quarterly compounding', () => {
  const normalized = normalizeInterestAccrualConfig({
    interestCalculationFrequency: 'Simple',
    interestPayoutFrequency: 'At maturity',
  })

  assert.equal(normalized.payoutFrequency, 'CUMULATIVE')
  assert.equal(normalized.compoundingEnabled, true)
  assert.equal(normalized.compoundingFrequency, 'QUARTERLY')
  assert.equal(normalized.calculationFrequency, 'QUARTERLY')
})

test('Quarterly calculation + quarterly payout stays non-compounding', () => {
  const normalized = normalizeInterestAccrualConfig({
    interestCalculationFrequency: 'Quarterly',
    interestPayoutFrequency: 'Quarterly',
  })

  assert.equal(normalized.payoutFrequency, 'QUARTERLY')
  assert.equal(normalized.compoundingEnabled, false)
  assert.equal(normalized.calculationFrequency, 'SIMPLE')
})

test('Periodic-payout FD settles its final partial payout period at maturity', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 200000,
      annualRate: 0.0725,
      valueDate: '2025-01-01',
      maturityDate: '2025-08-15',
      interestCalculationFrequency: 'Quarterly',
      interestPayoutFrequency: 'Quarterly',
    },
    parseFinancialYearLabel('2025-26'),
  )

  assert.ok(breakdown.estimatedInterestAccrued > 0)
  assert.equal(breakdown.estimatedInterestAccrued, 5403)
  assert.equal(
    breakdown.estimatedInterestPaid,
    8978,
    'Cash basis includes the prior-FY quarter paid on 1 April and the final stub settled at maturity',
  )
})

test('SCSS rounds each simple-interest calendar-quarter payment to the nearest rupee', () => {
  const principal = 1500000
  const annualRate = 0.0725
  const valueDate = '2025-04-01'
  const maturityDate = '2026-03-31'

  const breakdown = estimateInvestmentTaxView(
    {
      principal,
      annualRate,
      valueDate,
      maturityDate,
      interestCalculationFrequency: 'Quarterly',
      interestPayoutFrequency: 'Quarterly',
      institutionName: 'Quarterly Payout FD',
      investmentType: 'SCSS',
    },
    parseFinancialYearLabel('2025-26'),
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  const expectedSimpleInterest = Math.round((principal * annualRate) / 4) * 4

  assert.equal(breakdown.payoutFrequency, 'QUARTERLY')
  assert.equal(breakdown.calculationFrequency, 'SIMPLE')
  assert.equal(
    breakdown.estimatedTaxableInterest,
    expectedSimpleInterest,
    `Expected simple FY interest ${expectedSimpleInterest}, received ${breakdown.estimatedTaxableInterest}`,
  )
})

test('SCSS instrument label is recognized and uses calendar-quarter simple interest', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 1500000,
      annualRate: 0.074,
      valueDate: '2025-08-03',
      maturityDate: '2030-08-03',
      investmentType: 'SCSS',
    },
    parseFinancialYearLabel('2025-26'),
  )

  assert.equal(breakdown.appliedRule, 'SCSS_CALENDAR_QUARTER_SIMPLE')
  assert.equal(breakdown.calculationFrequency, 'SIMPLE')
  assert.equal(breakdown.payoutFrequency, 'QUARTERLY')
  assert.equal(breakdown.estimatedTaxableInterest, 73296)
})

test('Simple + At maturity compounds for row-19 style case', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 341621,
      annualRate: 0.0725,
      valueDate: '2025-01-22',
      maturityDate: '2026-07-22',
      interestCalculationFrequency: 'Simple',
      interestPayoutFrequency: 'At maturity',
      institutionName: 'Validation FD',
      investmentType: 'Term Deposit',
    },
    parseFinancialYearLabel('2026-27'),
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  assert.equal(breakdown.calculationFrequency, 'QUARTERLY')
  assert.equal(breakdown.payoutFrequency, 'CUMULATIVE')
  assert.ok(
    breakdown.estimatedTaxableInterest >= 8200 && breakdown.estimatedTaxableInterest <= 8350,
    `Expected maturity-date-exclusive compounded FY taxable interest near 8285, received ${breakdown.estimatedTaxableInterest}`,
  )
})

test('Cross-FY accrual stays continuous and yields multiple FY buckets', () => {
  const accruals = calculateFinancialYearInterestAccruals({
    principal: 200000,
    annualRate: 0.0725,
    valueDate: '2025-01-19',
    maturityDate: '2026-07-19',
    interestCalculationFrequency: 'Simple',
    interestPayoutFrequency: 'At maturity',
  })

  assert.deepEqual(
    accruals.map((entry) => entry.financialYear),
    ['2024-25', '2025-26', '2026-27'],
  )
  assert.ok(accruals[0].interestAccrued > 0)
  assert.ok(accruals[1].interestAccrued > accruals[0].interestAccrued)
  assert.ok(accruals[2].interestAccrued > 0)
})

test('Simple + At maturity yields compounded FY 2026-27 value near 4771 for 200000 case', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 200000,
      annualRate: 0.0725,
      valueDate: '2025-01-19',
      maturityDate: '2026-07-19',
      interestCalculationFrequency: 'Simple',
      interestPayoutFrequency: 'At maturity',
      institutionName: 'Validation FD',
      investmentType: 'Term Deposit',
    },
    parseFinancialYearLabel('2026-27'),
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  assert.equal(breakdown.calculationFrequency, 'QUARTERLY')
  assert.equal(breakdown.payoutFrequency, 'CUMULATIVE')
  assert.ok(
    breakdown.estimatedTaxableInterest >= 4700 && breakdown.estimatedTaxableInterest <= 4850,
    `Expected compounded FY taxable interest near 4771, received ${breakdown.estimatedTaxableInterest}`,
  )
})

test('Selected FY clips accrual when investment starts after FY start', () => {
  const fy = parseFinancialYearLabel('2026-27')
  const clippedBreakdown = estimateInvestmentTaxView(
    {
      principal: 200000,
      annualRate: 0.0725,
      valueDate: '2026-04-09',
      maturityDate: '2027-04-09',
      interestCalculationFrequency: 'Simple',
      interestPayoutFrequency: 'At maturity',
      institutionName: 'Clipped FD',
      investmentType: 'Term Deposit',
    },
    fy,
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  const fullAccruals = calculateFinancialYearInterestAccruals({
    principal: 200000,
    annualRate: 0.0725,
    valueDate: '2026-04-09',
    maturityDate: '2027-04-09',
    interestCalculationFrequency: 'Simple',
    interestPayoutFrequency: 'At maturity',
  })
  const totalAcrossTenure = fullAccruals.reduce((sum, entry) => sum + entry.interestAccrued, 0)

  assert.ok(
    clippedBreakdown.estimatedTaxableInterest < totalAcrossTenure,
    `Expected FY-clipped interest less than full-tenure interest; received clipped=${clippedBreakdown.estimatedTaxableInterest}, full=${totalAcrossTenure}`,
  )
  assert.ok(
    clippedBreakdown.estimatedTaxableInterest > 0,
    `Expected positive FY-clipped interest, received ${clippedBreakdown.estimatedTaxableInterest}`,
  )
  assert.ok(
    totalAcrossTenure - clippedBreakdown.estimatedTaxableInterest < 1000,
    `Expected only a small tail outside FY 2026-27 for an investment starting on 2026-04-09; received clipped=${clippedBreakdown.estimatedTaxableInterest}, full=${totalAcrossTenure}`,
  )
})

test('Selected FY returns zero when investment has no overlap with the FY', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 200000,
      annualRate: 0.0725,
      valueDate: '2024-01-01',
      maturityDate: '2024-12-31',
      interestCalculationFrequency: 'Simple',
      interestPayoutFrequency: 'At maturity',
      institutionName: 'Old FD',
      investmentType: 'Term Deposit',
    },
    parseFinancialYearLabel('2026-27'),
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  assert.equal(breakdown.appliedRule, 'OUTSIDE_FINANCIAL_YEAR')
  assert.equal(breakdown.estimatedTaxableInterest, 0)
})

test('Sum of FY splits stays aligned with full-tenure accrual for multi-FY FD', () => {
  const investment = {
    principal: 200000,
    annualRate: 0.0725,
    valueDate: '2025-01-19',
    maturityDate: '2026-07-19',
    interestCalculationFrequency: 'Simple',
    interestPayoutFrequency: 'At maturity',
    institutionName: 'Validation FD',
    investmentType: 'Term Deposit',
  }

  const accruals = calculateFinancialYearInterestAccruals(investment)
  const totalAcrossFinancialYears = accruals.reduce((sum, entry) => sum + entry.interestAccrued, 0)

  const fyTotals = ['2024-25', '2025-26', '2026-27'].map((financialYear) =>
    estimateInvestmentTaxView(investment, parseFinancialYearLabel(financialYear), {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    }).estimatedTaxableInterest,
  )

  const selectedFySum = fyTotals.reduce((sum, amount) => sum + amount, 0)
  assert.ok(
    Math.abs(selectedFySum - totalAcrossFinancialYears) <= 1,
    `Expected selected FY totals to reconcile with full-tenure accrual; received fySum=${selectedFySum}, full=${totalAcrossFinancialYears}`,
  )
})

test('Shifting start date by one day changes selected FY interest slightly', () => {
  const baseInvestment = {
    principal: 200000,
    annualRate: 0.0725,
    maturityDate: '2027-04-09',
    interestCalculationFrequency: 'Simple',
    interestPayoutFrequency: 'At maturity',
    institutionName: 'Shift Test FD',
    investmentType: 'Term Deposit',
  }
  const fy = parseFinancialYearLabel('2026-27')

  const startOnNinth = estimateInvestmentTaxView(
    {
      ...baseInvestment,
      valueDate: '2026-04-09',
    },
    fy,
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  const startOnTenth = estimateInvestmentTaxView(
    {
      ...baseInvestment,
      valueDate: '2026-04-10',
    },
    fy,
    {
      ownerId: 'owner-1',
      ownerName: 'Owner',
      ownerType: 'Individual',
      ownerTaxSlab: 0.3,
      hasConfiguredTaxProfile: true,
    },
  )

  assert.notEqual(
    startOnNinth.estimatedTaxableInterest,
    startOnTenth.estimatedTaxableInterest,
    'Expected one-day value-date shift to change selected FY interest',
  )
  assert.ok(
    Math.abs(startOnNinth.estimatedTaxableInterest - startOnTenth.estimatedTaxableInterest) < 100,
    `Expected one-day shift to create only a small delta; received ${startOnNinth.estimatedTaxableInterest} vs ${startOnTenth.estimatedTaxableInterest}`,
  )
})

test('Yearly compounding distributes FY accruals across a 5-year at-maturity deposit', () => {
  const accruals = calculateFinancialYearInterestAccruals({
    principal: 535000,
    annualRate: 0.068,
    valueDate: '2021-06-04',
    maturityDate: '2026-06-04',
    interestCalculationFrequency: 'Yearly',
    interestPayoutFrequency: 'At maturity',
  })

  assert.deepEqual(
    accruals.map((entry) => entry.financialYear),
    ['2021-22', '2022-23', '2023-24', '2024-25', '2025-26', '2026-27'],
  )

  const expected = {
    '2021-22': 29725,
    '2022-23': 38401,
    '2023-24': 41013,
    '2024-25': 43801,
    '2025-26': 46780,
    '2026-27': 8302,
  }

  accruals.forEach((entry) => {
    assert.ok(
      Math.abs(entry.interestAccrued - expected[entry.financialYear]) <= 300,
      `Expected FY ${entry.financialYear} near ${expected[entry.financialYear]}, received ${entry.interestAccrued}`,
    )
  })
})


test('Closed investments contribute only the interest attributable to the selected FY', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      id: 'closed-fd-1',
      principal: 100000,
      annualRate: 0.07,
      valueDate: '2025-04-01',
      maturityDate: '2026-01-01',
      closureDate: '2026-01-01',
      maturityBeforeTax: 110000,
      status: 'Closed',
      interestCalculationFrequency: 'Quarterly',
      interestPayoutFrequency: 'At maturity',
      tdsPercent: 10,
    },
    parseFinancialYearLabel('2025-26'),
  )

  assert.equal(breakdown.status, 'Closed')
  assert.equal(breakdown.estimatedTaxableInterest, 10000)
  assert.equal(breakdown.estimatedInterestPaid, 10000)
  assert.equal(breakdown.estimatedTds, 0, 'A TDS percentage must not be treated as rupee TDS paid')
  assert.equal(breakdown.estimatedAdditionalTaxLiability, 0, 'Tax liability is calculated by the tax API, not an assumed slab')
})

test('Investments maturing in the next FY contribute selected-FY accrual up to 31 March', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      id: 'next-fy-maturity',
      principal: 200000,
      annualRate: 0.0725,
      valueDate: '2025-10-01',
      maturityDate: '2026-07-01',
      interestCalculationFrequency: 'Quarterly',
      interestPayoutFrequency: 'At maturity',
      status: 'Open',
    },
    parseFinancialYearLabel('2025-26'),
  )

  assert.ok(breakdown.estimatedTaxableInterest > 0)
  assert.equal(breakdown.estimatedInterestPaid, 0, 'Cumulative interest is not received before next-FY maturity')
  assert.ok(breakdown.estimatedTaxableInterest < 200000 * 0.0725)
  assert.equal(breakdown.maturityDate, '2026-07-01')
})


test('Owner FY summary retains closed holdings and future maturities in the same interest rollup', () => {
  const summary = generateOwnerWiseFYTaxSummary(
    [
      {
        id: 'closed-fd',
        ownerId: 'owner-1',
        ownerName: 'Owner One',
        principal: 100000,
        annualRate: 0.07,
        valueDate: '2025-04-01',
        maturityDate: '2026-01-01',
        closureDate: '2026-01-01',
        maturityBeforeTax: 110000,
        status: 'Closed',
        interestCalculationFrequency: 'Quarterly',
        interestPayoutFrequency: 'At maturity',
      },
      {
        id: 'next-fy-fd',
        ownerId: 'owner-1',
        ownerName: 'Owner One',
        principal: 200000,
        annualRate: 0.0725,
        valueDate: '2025-10-01',
        maturityDate: '2026-07-01',
        status: 'Open',
        interestCalculationFrequency: 'Quarterly',
        interestPayoutFrequency: 'At maturity',
      },
    ],
    '2025-26',
  )

  assert.equal(summary.ownerWiseSummary.length, 1)
  assert.equal(summary.ownerWiseSummary[0].investmentCount, 2)
  assert.deepEqual(
    summary.ownerWiseSummary[0].investmentBreakdown.map((item) => item.status).sort(),
    ['Closed', 'Open'],
  )
  assert.ok(summary.ownerWiseSummary[0].totalEstimatedTaxableInterest > 10000)
})


test('Quarterly cumulative FD excludes maturity date and matches bank benchmark', () => {
  const investment = {
    principal: 371500,
    annualRate: 0.0645,
    valueDate: '2026-06-11',
    maturityDate: '2027-08-29',
    interestCalculationFrequency: 'Quarterly',
    interestPayoutFrequency: 'At maturity',
  }
  const bankMaturityAmount = 401577
  const accruedInterest = calculateFinancialYearInterestAccruals(investment)
    .reduce((sum, entry) => sum + entry.interestAccrued, 0)
  const estimatedMaturityAmount = investment.principal + accruedInterest

  assert.ok(
    Math.abs(estimatedMaturityAmount - bankMaturityAmount) <= 1,
    `Expected maturity amount near ${bankMaturityAmount}, received ${estimatedMaturityAmount}`,
  )
})


test('SCSS accrues simple interest in calendar quarters and credits quarterly cash on the next weekday', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 100000,
      annualRate: 0.082,
      valueDate: '2025-04-01',
      maturityDate: '2027-03-31',
      investmentType: 'SCSS',
      interestCalculationFrequency: 'Quarterly',
      interestPayoutFrequency: 'Quarterly',
    },
    parseFinancialYearLabel('2025-26'),
  )

  assert.equal(breakdown.appliedRule, 'SCSS_CALENDAR_QUARTER_SIMPLE')
  assert.equal(breakdown.calculationFrequency, 'SIMPLE')
  assert.equal(breakdown.payoutFrequency, 'QUARTERLY')
  assert.equal(breakdown.estimatedInterestAccrued, 8200)
  assert.equal(
    breakdown.estimatedInterestPaid,
    6150,
    'The March-quarter payment is credited on 1 April and belongs to the next FY',
  )
})

test('SCSS maturity on quarter-end pays the final quarter in the maturity FY', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 100000,
      annualRate: 0.082,
      valueDate: '2021-04-01',
      maturityDate: '2026-03-31',
      investmentType: 'SCSS',
    },
    parseFinancialYearLabel('2025-26'),
  )

  assert.equal(breakdown.estimatedInterestAccrued, 8200)
  assert.equal(breakdown.estimatedInterestPaid, 10250)
})

test('SCSS prorates a broken first quarter using actual days in that calendar quarter', () => {
  const breakdown = estimateInvestmentTaxView(
    {
      principal: 100000,
      annualRate: 0.082,
      valueDate: '2025-05-15',
      maturityDate: '2025-06-30',
      investmentType: 'Senior Citizens Savings Scheme',
    },
    parseFinancialYearLabel('2025-26'),
  )

  // 47 inclusive days from 15 May through 30 June; 91 days in Apr-Jun.
  assert.equal(breakdown.estimatedInterestAccrued, Math.round((47 * 2050) / 91))
  assert.equal(breakdown.estimatedInterestPaid, Math.round((47 * 2050) / 91))
})
