import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCurrentMarketOpportunitySet,
  isCurrentVerifiedOpportunity,
} from '../server/services/marketResearch.js'

const referenceTime = new Date('2026-12-20T12:00:00.000Z')
const verifiedBankFd = {
  recordId: 'bank-fd-001',
  category: 'bank_fd',
  issuer: 'Example Scheduled Bank',
  productName: 'Cumulative fixed deposit',
  rateType: 'published_rate',
  availabilityType: 'offer',
  annualRatePercent: 7.1,
  tenureMonths: 24,
  sourceName: 'Official bank rate card',
  sourceUrl: 'https://bank.example/rates',
  effectiveDate: '2026-12-01',
  verifiedAt: '2026-12-15T12:00:00.000Z',
  verificationStatus: 'verified',
  status: 'active',
}

test('accepts only fresh, verified, active market records with HTTPS provenance', () => {
  assert.equal(isCurrentVerifiedOpportunity(verifiedBankFd, referenceTime), true)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    availabilityType: 'market_observation',
  }, referenceTime), true)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    availabilityType: 'invalid',
  }, referenceTime), false)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    verificationStatus: 'pending',
  }, referenceTime), false)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    sourceUrl: 'http://bank.example/rates',
  }, referenceTime), false)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    status: 'superseded',
  }, referenceTime), false)
})

test('uses category-specific freshness windows and excludes expired or future-effective records', () => {
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    verifiedAt: '2026-11-01T12:00:00.000Z',
  }, referenceTime), false)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    category: 'government_security',
    verifiedAt: '2026-12-17T12:00:00.000Z',
  }, referenceTime), false)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    effectiveDate: '2026-12-21',
  }, referenceTime), false)
  assert.equal(isCurrentVerifiedOpportunity({
    ...verifiedBankFd,
    expiryDate: '2026-12-19',
  }, referenceTime), false)
})

test('returns traceable current opportunities and an explicit no-data status', () => {
  const result = buildCurrentMarketOpportunitySet([
    verifiedBankFd,
    { ...verifiedBankFd, recordId: 'pending-001', verificationStatus: 'pending' },
  ], referenceTime)

  assert.equal(result.status, 'verified_records_available')
  assert.equal(result.currentCount, 1)
  assert.equal(result.excludedCount, 1)
  assert.equal(result.opportunities[0].sourceUrl, 'https://bank.example/rates')
  assert.equal(result.opportunities[0].availabilityType, 'offer')

  const empty = buildCurrentMarketOpportunitySet([], referenceTime)
  assert.equal(empty.status, 'no_fresh_verified_records')
  assert.equal(empty.currentCount, 0)
})
