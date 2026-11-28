import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import {
  createRequestSchemas,
  mergeDepositUpdate,
  validateDepositFinancialFields,
} from '../server/services/schemas.js'

const {
  depositWriteBodySchema,
  depositCreateBodySchema,
  depositWriteBodySchemaBase,
  depositCompleteUpdateBodySchema,
  depositUpdateBodySchema,
  investmentRenewalBodySchema,
} = createRequestSchemas({ z })

const validInvestment = {
  id: 'fd-1',
  bankName: 'Example Bank',
  holderName: 'Owner',
  principalAmount: 100000,
  interestRate: 7.25,
  investmentDate: '2026-04-01',
  maturityDate: '2027-04-01',
  maturityBeforeTax: 107250,
  maturityAfterTax: 106250,
  tdsPercent: 10,
  tdsAmount: 1000,
  interestPayoutBeforeTds: 1800,
  interestPayoutAfterTds: 1620,
  payoutMode: 'quarterly-fy',
  status: 'Open',
}

const validRenewal = {
  closedInvestment: {
    ...validInvestment,
    status: 'Closed',
    closureDate: '2027-03-01',
  },
  successorInvestment: {
    ...validInvestment,
    id: 'fd-2',
    investmentDate: '2027-03-01',
    maturityDate: '2028-03-01',
  },
}

test('valid investment payload passes create and write schemas', () => {
  assert.equal(depositCreateBodySchema.safeParse(validInvestment).success, true)
  assert.equal(depositWriteBodySchema.safeParse(validInvestment).success, true)
})

test('zero and negative principal are rejected', () => {
  assert.equal(depositCreateBodySchema.safeParse({ ...validInvestment, principalAmount: 0 }).success, false)
  assert.equal(depositCreateBodySchema.safeParse({ ...validInvestment, principalAmount: -100 }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, principalAmount: 0 }).success, false)
})

test('NaN and Infinity are rejected by numeric fields', () => {
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, principalAmount: Number.NaN }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, interestRate: Number.POSITIVE_INFINITY }).success, false)
})

test('TDS percentage and amount ranges are enforced', () => {
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, tdsPercent: -1 }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, tdsPercent: 101 }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, tdsAmount: -1 }).success, false)
})

test('invalid calendar dates and maturity before investment are rejected', () => {
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, investmentDate: '2026-02-30' }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, maturityDate: '2026-03-31' }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({
    ...validInvestment,
    status: 'Closed',
    closureDate: '2026-03-31',
  }).success, false)
})

test('valid early closure is accepted', () => {
  assert.equal(depositWriteBodySchema.safeParse({
    ...validInvestment,
    status: 'Closed',
    closureDate: '2026-10-01',
  }).success, true)
})

test('gross and net maturity and payout inconsistencies are rejected', () => {
  assert.equal(depositWriteBodySchema.safeParse({
    ...validInvestment,
    maturityBeforeTax: 100000,
    maturityAfterTax: 100001,
  }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({
    ...validInvestment,
    interestPayoutBeforeTds: 100,
    interestPayoutAfterTds: 101,
  }).success, false)
})

test('negative payout and maturity amounts are rejected', () => {
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, maturityBeforeTax: -1 }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, interestPayoutBeforeTds: -1 }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, maturityAfterTax: -1 }).success, false)
})

test('interest rate may be non-negative or negative until product semantics are established', () => {
  assert.equal(validateDepositFinancialFields({ ...validInvestment, interestRate: -1 }).length, 0)
  assert.equal(depositWriteBodySchema.safeParse({ ...validInvestment, interestRate: -1 }).success, true)
})

test('payout overrides reject negative and net-over-gross values', () => {
  assert.equal(depositWriteBodySchema.safeParse({
    ...validInvestment,
    interestPayoutOverrides: [{ key: 'first', grossAmount: 100, netAmount: 101 }],
  }).success, false)
  assert.equal(depositWriteBodySchema.safeParse({
    ...validInvestment,
    interestPayoutOverrides: [{ key: 'final', grossAmount: -100, netAmount: -110 }],
  }).success, false)
})

test('backup base schema preserves legacy payload compatibility while write schema is strict', () => {
  const legacyPayload = {
    ...validInvestment,
    maturityBeforeTax: -1,
    maturityAfterTax: -2,
  }
  assert.equal(depositWriteBodySchemaBase.safeParse(legacyPayload).success, true)
  assert.equal(depositWriteBodySchema.safeParse(legacyPayload).success, false)
})

test('partial update accepts one ordinary field without principal or dates', () => {
  assert.equal(depositUpdateBodySchema.safeParse({ notes: 'Updated notes' }).success, true)
  assert.equal(depositUpdateBodySchema.safeParse({ maturityAfterTax: 115000 }).success, true)
  assert.equal(depositUpdateBodySchema.safeParse({ isDeleted: false }).success, true)
})

test('partial update rejects empty required values, non-finite principal, and invalid dates', () => {
  for (const payload of [
    { principalAmount: '' },
    { investmentDate: '' },
    { maturityDate: '' },
    { principalAmount: Number.POSITIVE_INFINITY },
    { investmentDate: '2026-02-30' },
    { maturityDate: '2026-02-30' },
  ]) {
    assert.equal(depositUpdateBodySchema.safeParse(payload).success, false)
  }
})

test('merged partial update requires existing principal and dates while preserving omitted values', () => {
  const merged = mergeDepositUpdate(validInvestment, { notes: 'Updated notes' })
  assert.equal(depositCompleteUpdateBodySchema.safeParse(merged).success, true)
  assert.equal(merged.principalAmount, validInvestment.principalAmount)
  assert.equal(merged.investmentDate, validInvestment.investmentDate)
  assert.equal(merged.maturityDate, validInvestment.maturityDate)

  for (const field of ['principalAmount', 'investmentDate', 'maturityDate']) {
    const missingExistingValue = mergeDepositUpdate(
      { ...validInvestment, [field]: '' },
      { notes: 'Updated notes' },
    )
    assert.equal(depositCompleteUpdateBodySchema.safeParse(missingExistingValue).success, false)
  }

  assert.equal(depositCompleteUpdateBodySchema.safeParse(mergeDepositUpdate(
    { ...validInvestment, principalAmount: Number.POSITIVE_INFINITY },
    { notes: 'Updated notes' },
  )).success, false)
  for (const field of ['investmentDate', 'maturityDate']) {
    assert.equal(depositCompleteUpdateBodySchema.safeParse(mergeDepositUpdate(
      { ...validInvestment, [field]: '2026-02-30' },
      { notes: 'Updated notes' },
    )).success, false)
  }
})

test('renewal requires complete valid financial records for both investments', () => {
  assert.equal(investmentRenewalBodySchema.safeParse(validRenewal).success, true)

  for (const investmentKey of ['closedInvestment', 'successorInvestment']) {
    for (const field of ['principalAmount', 'investmentDate', 'maturityDate']) {
      const payload = {
        ...validRenewal,
        [investmentKey]: { ...validRenewal[investmentKey] },
      }
      delete payload[investmentKey][field]
      assert.equal(investmentRenewalBodySchema.safeParse(payload).success, false)
    }

    for (const [field, value] of [
      ['principalAmount', Number.POSITIVE_INFINITY],
      ['principalAmount', 0],
      ['investmentDate', ''],
      ['investmentDate', '2026-02-30'],
      ['maturityDate', ''],
      ['maturityDate', '2026-03-31'],
    ]) {
      const payload = {
        ...validRenewal,
        [investmentKey]: { ...validRenewal[investmentKey], [field]: value },
      }
      assert.equal(investmentRenewalBodySchema.safeParse(payload).success, false)
    }
  }

  assert.equal(investmentRenewalBodySchema.safeParse({
    ...validRenewal,
    successorInvestment: {
      ...validRenewal.successorInvestment,
      maturityAfterTax: 107251,
    },
  }).success, false)
})

test('partial update merges existing gross and net maturity values', () => {
  const existing = {
    ...validInvestment,
    maturityBeforeTax: 120000,
    maturityAfterTax: 110000,
  }
  const rejected = mergeDepositUpdate(existing, { maturityAfterTax: 125000 })
  assert.equal(depositWriteBodySchema.safeParse(rejected).success, false)

  const accepted = mergeDepositUpdate(existing, { maturityBeforeTax: 130000 })
  assert.equal(depositWriteBodySchema.safeParse(accepted).success, true)

  const previouslyInconsistent = mergeDepositUpdate(
    { ...existing, maturityBeforeTax: 120000, maturityAfterTax: 125000 },
    { maturityBeforeTax: 130000 },
  )
  assert.equal(depositWriteBodySchema.safeParse(previouslyInconsistent).success, true)
})

test('partial update rejects protected and ownership fields', () => {
  assert.equal(depositUpdateBodySchema.safeParse({ ownerUserId: 'other-owner' }).success, false)
  assert.equal(depositUpdateBodySchema.safeParse({ createdByUserId: 'other-user' }).success, false)
  assert.equal(depositUpdateBodySchema.safeParse({ _id: 'foreign-id' }).success, false)
})

test('partial update rejects invalid supplied numeric values', () => {
  assert.equal(depositUpdateBodySchema.safeParse({ principalAmount: 0 }).success, false)
  assert.equal(depositUpdateBodySchema.safeParse({ interestRate: Number.NaN }).success, false)
  assert.equal(depositUpdateBodySchema.safeParse({ maturityAfterTax: -1 }).success, false)
})
