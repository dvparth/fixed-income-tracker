import { buildCurrentMarketOpportunitySet, MARKET_OPPORTUNITY_CATEGORIES } from '../services/marketResearch.js'

const dateString = (z) => z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}, 'Date must be a valid YYYY-MM-DD calendar date')
const optionalDate = (z) => dateString(z).optional().nullable()

export const registerMarketOpportunityRoutes = (app, dependencies) => {
  const {
    MarketOpportunity,
    crypto,
    requireAdmin,
    requireAuth,
    validateRequest,
    writeAdminAuditLog,
    z,
  } = dependencies

  const recordSchema = z.object({
    productKey: z.string().trim().min(2).max(120),
    category: z.enum(MARKET_OPPORTUNITY_CATEGORIES),
    issuer: z.string().trim().min(2).max(160),
    productName: z.string().trim().min(2).max(160),
    instrumentType: z.string().trim().max(80).optional().default(''),
    rateType: z.enum(['published_rate', 'coupon_rate', 'yield_to_maturity', 'discount_yield']),
    availabilityType: z.enum(['offer', 'market_observation', 'reference_yield']),
    annualRatePercent: z.coerce.number().min(0).max(100),
    tenureMonths: z.coerce.number().min(0).max(1200).optional().nullable(),
    maturityDate: optionalDate(z),
    minimumInvestment: z.coerce.number().min(0).optional().nullable(),
    maximumInvestment: z.coerce.number().min(0).optional().nullable(),
    creditRating: z.string().trim().max(20).optional().default(''),
    ratingAgency: z.string().trim().max(80).optional().default(''),
    ratingScale: z.enum(['long_term', 'short_term', '']).optional().default(''),
    payoutFrequency: z.string().trim().max(80).optional().default(''),
    liquidityTerms: z.string().trim().max(500).optional().default(''),
    eligibility: z.string().trim().max(500).optional().default(''),
    riskNotes: z.string().trim().max(800).optional().default(''),
    sourceName: z.string().trim().min(2).max(120),
    sourceUrl: z.string().url().refine((value) => value.startsWith('https://'), 'Source URL must use HTTPS'),
    effectiveDate: dateString(z),
    expiryDate: optionalDate(z),
    verificationStatus: z.enum(['pending', 'verified', 'rejected']).default('pending'),
    verifiedAt: z.string().datetime().optional(),
    supersedesRecordId: z.string().trim().max(120).optional().default(''),
  }).strict().superRefine((record, context) => {
    if (record.verificationStatus === 'verified' && !record.verifiedAt) {
      context.addIssue({ code: 'custom', path: ['verifiedAt'], message: 'A verified record requires a verification timestamp.' })
    }
    if (record.category === 'corporate_bond') {
      const allowedLongTerm = ['AAA', 'AA+', 'AA', 'AA-']
      const allowedShortTerm = ['A1+']
      const validRating = record.ratingScale === 'long_term'
        ? allowedLongTerm.includes(record.creditRating)
        : record.ratingScale === 'short_term' && allowedShortTerm.includes(record.creditRating)
      if (!record.ratingAgency || !validRating) {
        context.addIssue({
          code: 'custom',
          path: ['creditRating'],
          message: 'Corporate bonds require a named rating agency and a qualifying long-term rating (AAA to AA-) or short-term rating (A1+).',
        })
      }
    }
    if (record.minimumInvestment != null && record.maximumInvestment != null
      && record.maximumInvestment < record.minimumInvestment) {
      context.addIssue({ code: 'custom', path: ['maximumInvestment'], message: 'Maximum investment cannot be below minimum investment.' })
    }
  })

  app.get(
    '/api/market-opportunities',
    requireAuth,
    validateRequest(z.object({
      category: z.enum(MARKET_OPPORTUNITY_CATEGORIES).optional(),
    }).strict(), 'query'),
    async (request, response) => {
      const records = await MarketOpportunity.find({
        status: 'active',
        ...(request.query?.category ? { category: request.query.category } : {}),
      }).sort({ category: 1, issuer: 1, productName: 1 }).limit(500).lean()
      response.json(buildCurrentMarketOpportunitySet(records))
    },
  )

  app.get(
    '/api/admin/market-opportunities',
    requireAuth,
    requireAdmin,
    async (_request, response) => {
      const records = await MarketOpportunity.find({})
        .sort({ updatedAt: -1 })
        .limit(500)
        .lean()
      response.json({ records })
    },
  )

  app.post(
    '/api/admin/market-opportunities',
    requireAuth,
    requireAdmin,
    validateRequest(recordSchema),
    async (request, response) => {
      const input = request.body
      let previousRecord = null
      if (input.supersedesRecordId) {
        previousRecord = await MarketOpportunity.findOne({
          recordId: input.supersedesRecordId,
          status: 'active',
        })
        if (!previousRecord) {
          response.status(404).json({ message: 'The market record to supersede was not found or is no longer active.' })
          return
        }
        if (previousRecord.productKey !== input.productKey || previousRecord.category !== input.category) {
          response.status(400).json({ message: 'A new version can only supersede a record with the same product key and category.' })
          return
        }
        if (input.verificationStatus === 'verified') {
          const currentVerifiedRecord = await MarketOpportunity.findOne({
            productKey: input.productKey,
            category: input.category,
            status: 'active',
            verificationStatus: 'verified',
          }).lean()
          if (currentVerifiedRecord && currentVerifiedRecord.recordId !== previousRecord.recordId) {
            response.status(409).json({ message: 'Select the currently verified version to replace it; pending records do not replace live offers.' })
            return
          }
        }
      } else if (input.verificationStatus === 'verified') {
        const existingVerifiedRecord = await MarketOpportunity.findOne({
          productKey: input.productKey,
          category: input.category,
          status: 'active',
          verificationStatus: 'verified',
        }).lean()
        if (existingVerifiedRecord) {
          response.status(409).json({ message: 'A verified record already uses this product key. Select it as the version to supersede after verifying the replacement source.' })
          return
        }
      }

      const latestVersion = await MarketOpportunity.findOne({
        productKey: input.productKey,
        category: input.category,
      }).sort({ version: -1 }).lean()
      const recordId = crypto.randomUUID()
      const created = await MarketOpportunity.create({
        ...input,
        recordId,
        effectiveDate: new Date(input.effectiveDate),
        expiryDate: input.expiryDate ? new Date(input.expiryDate) : null,
        maturityDate: input.maturityDate ? new Date(input.maturityDate) : null,
        verifiedAt: input.verifiedAt ? new Date(input.verifiedAt) : null,
        verifiedByUserId: input.verificationStatus === 'verified' ? request.sessionUser.id : '',
        version: latestVersion ? latestVersion.version + 1 : 1,
        createdByUserId: request.sessionUser.id,
      })

      if (previousRecord && input.verificationStatus === 'verified') {
        const supersedeResult = await MarketOpportunity.updateOne(
          { recordId: previousRecord.recordId, status: 'active' },
          { $set: { status: 'superseded' } },
        )
        if (supersedeResult.modifiedCount !== 1) {
          await MarketOpportunity.deleteOne({ recordId })
          response.status(409).json({ message: 'The market record changed while this version was being created. Refresh the catalogue and retry.' })
          return
        }
      }

      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: 'admin.marketOpportunity.create',
        targetType: 'marketOpportunity',
        targetRecordId: recordId,
        metadata: {
          category: created.category,
          productKey: created.productKey,
          verificationStatus: created.verificationStatus,
          supersedesRecordId: created.supersedesRecordId,
        },
      })

      response.status(201).json({
        record: {
          recordId: created.recordId,
          productKey: created.productKey,
          category: created.category,
          verificationStatus: created.verificationStatus,
          status: created.status,
          version: created.version,
        },
      })
    },
  )
}
