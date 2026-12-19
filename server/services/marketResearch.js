export const MARKET_OPPORTUNITY_CATEGORIES = Object.freeze([
  'government_security',
  'bank_fd',
  'corporate_bond',
])

export const MARKET_AVAILABILITY_TYPES = Object.freeze(['offer', 'market_observation', 'reference_yield'])

export const MARKET_DATA_FRESHNESS_DAYS = Object.freeze({
  government_security: 2,
  bank_fd: 14,
  corporate_bond: 2,
})

const validDate = (value) => {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const safeHttpsUrl = (value) => {
  try {
    return new URL(String(value || '')).protocol === 'https:'
  } catch {
    return false
  }
}

export const isCurrentVerifiedOpportunity = (record, asOf = new Date()) => {
  const category = String(record?.category || '')
  const freshnessDays = MARKET_DATA_FRESHNESS_DAYS[category]
  if (!freshnessDays || !MARKET_AVAILABILITY_TYPES.includes(record?.availabilityType)) return false
  if (record?.verificationStatus !== 'verified' || record?.status !== 'active') return false
  if (!safeHttpsUrl(record?.sourceUrl)) return false

  const verifiedAt = validDate(record?.verifiedAt)
  const effectiveDate = validDate(record?.effectiveDate)
  const expiryDate = validDate(record?.expiryDate)
  const referenceDate = validDate(asOf) || new Date()
  if (!verifiedAt || !effectiveDate || verifiedAt > referenceDate || effectiveDate > referenceDate) return false
  if (expiryDate && expiryDate < referenceDate) return false
  return referenceDate.getTime() - verifiedAt.getTime() <= freshnessDays * 24 * 60 * 60 * 1000
}

export const buildCurrentMarketOpportunitySet = (records, asOf = new Date()) => {
  const allRecords = Array.isArray(records) ? records : []
  const current = allRecords
    .filter((record) => isCurrentVerifiedOpportunity(record, asOf))
    .map((record) => ({
      recordId: String(record.recordId || ''),
      category: record.category,
      issuer: String(record.issuer || ''),
      productName: String(record.productName || ''),
      instrumentType: String(record.instrumentType || ''),
      rateType: record.rateType,
      availabilityType: record.availabilityType,
      annualRatePercent: Number(record.annualRatePercent),
      tenureMonths: record.tenureMonths != null && Number.isFinite(Number(record.tenureMonths)) ? Number(record.tenureMonths) : null,
      maturityDate: validDate(record.maturityDate)?.toISOString().slice(0, 10) || null,
      minimumInvestment: record.minimumInvestment != null && Number.isFinite(Number(record.minimumInvestment)) ? Number(record.minimumInvestment) : null,
      maximumInvestment: record.maximumInvestment != null && Number.isFinite(Number(record.maximumInvestment)) ? Number(record.maximumInvestment) : null,
      creditRating: String(record.creditRating || ''),
      ratingAgency: String(record.ratingAgency || ''),
      payoutFrequency: String(record.payoutFrequency || ''),
      liquidityTerms: String(record.liquidityTerms || ''),
      eligibility: String(record.eligibility || ''),
      riskNotes: String(record.riskNotes || ''),
      sourceName: String(record.sourceName || ''),
      sourceUrl: String(record.sourceUrl || ''),
      effectiveDate: validDate(record.effectiveDate)?.toISOString().slice(0, 10) || '',
      verifiedAt: validDate(record.verifiedAt)?.toISOString() || '',
    }))
    .sort((a, b) => a.category.localeCompare(b.category)
      || a.issuer.localeCompare(b.issuer)
      || a.productName.localeCompare(b.productName))

  const excluded = allRecords.length - current.length
  return {
    asOf: (validDate(asOf) || new Date()).toISOString(),
    status: current.length ? 'verified_records_available' : 'no_fresh_verified_records',
    currentCount: current.length,
    excludedCount: excluded,
    freshnessDaysByCategory: MARKET_DATA_FRESHNESS_DAYS,
    opportunities: current,
  }
}
