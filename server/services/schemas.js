export const validateDepositFinancialFields = (payload = {}) => {
  const issues = []
  const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
  const isNonEmptyNumber = (value) => value !== '' && value !== null && value !== undefined && isNumber(value)

  const validateNonNegative = (field, label) => {
    if (isNonEmptyNumber(payload[field]) && payload[field] < 0) {
      issues.push({ path: [field], message: `${label} must not be negative.` })
    }
  }

  if (isNonEmptyNumber(payload.principalAmount) && payload.principalAmount <= 0) {
    issues.push({
      path: ['principalAmount'],
      message: 'Principal amount must be greater than zero.',
    })
  }

  validateNonNegative('maturityBeforeTax', 'Maturity amount before TDS')
  validateNonNegative('maturityAfterTax', 'Maturity amount after TDS')
  validateNonNegative('tdsAmount', 'TDS amount')
  validateNonNegative('interestPayoutBeforeTds', 'Gross interest payout')
  validateNonNegative('interestPayoutAfterTds', 'Net interest payout')
  validateNonNegative('totalInterestEarned', 'Total interest earned')

  if (Array.isArray(payload.interestPayoutOverrides)) {
    payload.interestPayoutOverrides.forEach((override, index) => {
      if (isNonEmptyNumber(override?.grossAmount) && override.grossAmount < 0) {
        issues.push({
          path: ['interestPayoutOverrides', index, 'grossAmount'],
          message: 'Gross payout override must not be negative.',
        })
      }
      if (isNonEmptyNumber(override?.netAmount) && override.netAmount < 0) {
        issues.push({
          path: ['interestPayoutOverrides', index, 'netAmount'],
          message: 'Net payout override must not be negative.',
        })
      }
      if (isNonEmptyNumber(override?.grossAmount) &&
          isNonEmptyNumber(override?.netAmount) &&
          override.netAmount > override.grossAmount) {
        issues.push({
          path: ['interestPayoutOverrides', index, 'netAmount'],
          message: 'Net payout override must not exceed gross payout override.',
        })
      }
    })
  }

  if (isNonEmptyNumber(payload.tdsPercent) &&
      (payload.tdsPercent < 0 || payload.tdsPercent > 100)) {
    issues.push({
      path: ['tdsPercent'],
      message: 'TDS percentage must be between 0 and 100.',
    })
  }

  if (isNonEmptyNumber(payload.maturityBeforeTax) &&
      isNonEmptyNumber(payload.maturityAfterTax) &&
      payload.maturityAfterTax > payload.maturityBeforeTax) {
    issues.push({
      path: ['maturityAfterTax'],
      message: 'Net maturity proceeds must not exceed gross maturity proceeds.',
    })
  }

  if (isNonEmptyNumber(payload.interestPayoutBeforeTds) &&
      isNonEmptyNumber(payload.interestPayoutAfterTds) &&
      payload.interestPayoutAfterTds > payload.interestPayoutBeforeTds) {
    issues.push({
      path: ['interestPayoutAfterTds'],
      message: 'Net interest payout must not exceed gross interest payout.',
    })
  }

  if (payload.investmentDate && payload.maturityDate &&
      payload.maturityDate < payload.investmentDate) {
    issues.push({
      path: ['maturityDate'],
      message: 'Maturity date must be on or after investment date.',
    })
  }

  if (payload.investmentDate && payload.closureDate &&
      payload.closureDate < payload.investmentDate) {
    issues.push({
      path: ['closureDate'],
      message: 'Closure date must be on or after investment date.',
    })
  }

  return issues
}

export const mergeDepositUpdate = (existing = {}, updatePayload = {}) => {
  const mutableFields = [
    'bankName',
    'branchCity',
    'holderName',
    'fundingSource',
    'instrumentType',
    'calculationFrequency',
    'payoutMode',
    'yearlyPayoutMonthDay',
    'interestPayoutBeforeTds',
    'interestPayoutAfterTds',
    'interestPayoutSchedule',
    'interestPayoutOverrides',
    'accountNumber',
    'tenureYears',
    'tenureMonths',
    'tenureDays',
    'interestRate',
    'principalAmount',
    'investmentDate',
    'maturityDate',
    'closureDate',
    'maturityBeforeTax',
    'maturityAfterTax',
    'totalInterestEarned',
    'tdsPercent',
    'tdsAmount',
    'status',
    'allocations',
    'cashSettlements',
    'notes',
  ]

  const complete = {}
  mutableFields.forEach((field) => {
    if (existing[field] !== undefined) {
      complete[field] = existing[field] === null ? '' : existing[field]
    }
  })
  Object.assign(complete, updatePayload)
  return complete
}

export const createRequestSchemas = ({ z }) => {
  const isValidDateOnly = (value) => {
    const date = String(value || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return false
    }

    const [year, month, day] = date.split('-').map(Number)
    const candidate = new Date(Date.UTC(year, month - 1, day))
    return (
      candidate.getUTCFullYear() === year &&
      candidate.getUTCMonth() === month - 1 &&
      candidate.getUTCDate() === day
    )
  }

  const optionalTextField = z.union([z.string(), z.literal('')]).optional()
  
  const numericFormField = z.union([z.number().finite(), z.literal('')]).optional()
  const dateOnlyField = z.union([
    z.string().refine(isValidDateOnly, 'Must be a valid date in YYYY-MM-DD format.'),
    z.literal(''),
  ]).optional()
  
  const booleanField = z.boolean().optional()
  
  const idParamSchema = z.object({ id: z.string().trim().min(1).max(240) }).strict()
  
  const ownerScopedQuerySchema = z.object({
      ownerUserId: z.string().trim().min(1).max(120).optional(),
    }).strict()
  
  const taxQuerySchema = ownerScopedQuerySchema.extend({
      fy: z.string().trim().min(1).max(12).optional(),
    }).strict()
  
  const importQuerySchema = ownerScopedQuerySchema.extend({
      dryRun: z.enum(['true', 'false']).optional(),
    }).strict()
  
  const googleAuthBodySchema = z.object({
      credential: z.string().trim().min(1),
    }).strict()
  
  const googleRedirectAuthBodySchema = googleAuthBodySchema.extend({
      g_csrf_token: z.string().trim().min(1).optional(),
    }).passthrough()
  
  const shareCreateBodySchema = z.object({
      guestEmail: z.string().trim().email().max(320),
    }).strict()
  
  const allocationSchema = z.object({
      eventId: z.string().trim().min(1).max(260),
      amount: z.number().positive(),
    }).strict()
  
  const salaryUnavailableSchema = z.object({
      id: z.string().trim().min(1).max(120).optional(),
      amount: z.number().positive(),
      reason: z.string().trim().min(1).max(240),
    }).strict()
  
  const salaryInvestmentAllocationSchema = z.object({
      id: z.string().trim().min(1).max(120).optional(),
      investmentId: z.string().trim().min(1).max(240),
      amount: z.number().positive(),
    }).strict()
  
  const salarySavingBodySchema = z.object({
      salaryMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      amount: z.number().positive(),
      unavailable: z.array(salaryUnavailableSchema).optional(),
      investmentAllocations: z.array(salaryInvestmentAllocationSchema).optional(),
      notes: optionalTextField,
    }).strict()
  
  const backupTimestampField = z.union([z.string(), z.date()]).optional()
  
  const salarySavingBackupSchema = salarySavingBodySchema.extend({
      id: z.string().trim().min(1).max(240),
      ownerUserId: optionalTextField,
      createdByUserId: optionalTextField,
      updatedByUserId: optionalTextField,
      createdAt: backupTimestampField,
      updatedAt: backupTimestampField,
      _id: z.any().optional(),
      __v: z.any().optional(),
    }).strict()
  
  const cashSettlementSchema = z.object({
      eventId: z.string().trim().min(1).max(260),
      amount: z.number().positive(),
      settledAt: optionalTextField,
    }).strict()
  
  const interestPayoutOverrideSchema = z.object({
      key: z.enum(['first', 'final']),
      grossAmount: numericFormField.optional(),
      netAmount: numericFormField.optional(),
    }).strict()
  
  const depositWriteBodySchemaBase = z.object({
      id: z.string().trim().min(1).max(240).optional(),
      parentInvestmentId: optionalTextField,
      srNo: numericFormField,
      bankName: optionalTextField,
      branchCity: optionalTextField,
      holderName: optionalTextField,
      fundingSource: optionalTextField,
      instrumentType: optionalTextField,
      calculationFrequency: optionalTextField,
      payoutMode: optionalTextField,
      yearlyPayoutMonthDay: optionalTextField,
      interestPayoutBeforeTds: numericFormField,
      interestPayoutAfterTds: numericFormField,
      interestPayoutSchedule: optionalTextField,
      interestPayoutOverrides: z.array(interestPayoutOverrideSchema).optional(),
      accountNumber: optionalTextField,
      tenureYears: numericFormField,
      tenureMonths: numericFormField,
      tenureDays: numericFormField,
      interestRate: numericFormField,
      principalAmount: numericFormField,
      investmentDate: dateOnlyField,
      maturityDate: dateOnlyField,
      closureDate: dateOnlyField,
      maturityBeforeTax: numericFormField,
      maturityAfterTax: numericFormField,
      totalInterestEarned: numericFormField,
      tdsPercent: numericFormField,
      tdsAmount: numericFormField,
      status: optionalTextField,
      allocations: z.array(allocationSchema).optional(),
      cashSettlements: z.array(cashSettlementSchema).optional(),
      notes: optionalTextField,
      isDeleted: booleanField,
      deletedAt: optionalTextField,
      ownerUserId: optionalTextField,
      createdByUserId: optionalTextField,
      updatedByUserId: optionalTextField,
      createdAt: backupTimestampField,
      updatedAt: backupTimestampField,
      _id: z.any().optional(),
      __v: z.any().optional(),
    }).strict()

  const depositWriteBodySchema = depositWriteBodySchemaBase.superRefine((payload, context) => {
      const issues = validateDepositFinancialFields(payload)
      issues.forEach((issue) => {
        context.addIssue({
          code: 'custom',
          path: issue.path,
          message: issue.message,
        })
      })
    })

  const depositCompleteInvestmentBodySchema = depositWriteBodySchemaBase.safeExtend({
    principalAmount: z.number().finite().positive(),
    investmentDate: z.string().refine(isValidDateOnly, 'Must be a valid date in YYYY-MM-DD format.'),
    maturityDate: z.string().refine(isValidDateOnly, 'Must be a valid date in YYYY-MM-DD format.'),
  }).superRefine((payload, context) => {
    validateDepositFinancialFields(payload).forEach((issue) => {
      context.addIssue({
        code: 'custom',
        path: issue.path,
        message: issue.message,
      })
    })
  })

  const depositCompleteUpdateBodySchema = depositCompleteInvestmentBodySchema

  const depositCreateBodySchema = depositWriteBodySchemaBase.safeExtend({
    principalAmount: z.union([z.number().finite().positive(), z.literal('')]).optional(),
  }).superRefine((payload, context) => {
    validateDepositFinancialFields(payload).forEach((issue) => {
      context.addIssue({
        code: 'custom',
        path: issue.path,
        message: issue.message,
      })
    })
    if (payload.principalAmount === '' || payload.principalAmount === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['principalAmount'],
        message: 'Principal amount is required and must be greater than zero.',
      })
    }
    if (!payload.investmentDate) {
      context.addIssue({
        code: 'custom',
        path: ['investmentDate'],
        message: 'Investment date is required.',
      })
    }
    if (!payload.maturityDate) {
      context.addIssue({
        code: 'custom',
        path: ['maturityDate'],
        message: 'Maturity date is required.',
      })
    }
  })

  const depositUpdateBodySchema = depositWriteBodySchemaBase
    .omit({
      ownerUserId: true,
      createdByUserId: true,
      updatedByUserId: true,
      createdAt: true,
      updatedAt: true,
      _id: true,
      __v: true,
      deletedAt: true,
    })
    .partial()
    .superRefine((payload, context) => {
      if (Object.keys(payload).length === 0) {
        context.addIssue({
          code: 'custom',
          path: [],
          message: 'At least one editable field must be supplied.',
        })
      }
      validateDepositFinancialFields(payload).forEach((issue) => {
        context.addIssue({
          code: 'custom',
          path: issue.path,
          message: issue.message,
        })
      })
      const requiredFields = [
        ['principalAmount', 'Principal amount must be greater than zero.'],
        ['investmentDate', 'Investment date is required.'],
        ['maturityDate', 'Maturity date is required.'],
      ]
      requiredFields.forEach(([field, message]) => {
        if (
          Object.prototype.hasOwnProperty.call(payload, field) &&
          payload[field] === ''
        ) {
          context.addIssue({
            code: 'custom',
            path: [field],
            message,
          })
        }
      })
    })
  
  const investmentRenewalAllocationSchema = z.object({
      salarySavingId: z.string().trim().min(1).max(240),
      amount: z.number().nonnegative(),
    }).strict()
  
  const investmentRenewalBodySchema = z.object({
      closedInvestment: depositCompleteInvestmentBodySchema,
      successorInvestment: depositCompleteInvestmentBodySchema,
      salaryAllocations: z.array(investmentRenewalAllocationSchema).optional(),
    }).strict()
  
  const namedMasterItemSchema = z.object({
      id: z.string().trim().max(120).optional(),
      name: z.string().trim().min(1).max(160),
    }).strict()
  
  const ownerMasterSchema = namedMasterItemSchema.extend({
      ownerType: z.string().trim().max(80).optional(),
      isHuf: z.boolean().optional(),
      age: z.number().int().min(0).max(120).nullable().optional(),
      residentialStatus: z.enum(['resident', 'rnor', 'non-resident']).or(z.literal('')).optional(),
      taxSlabRate: z.number().min(0).max(100).optional(),
      aliases: z.array(z.string().trim().min(1).max(160)).optional(),
    }).strict()
  
  const institutionMasterSchema = namedMasterItemSchema.extend({
      branches: z.array(namedMasterItemSchema).optional(),
    }).strict()
  
  const masterDataBodySchema = z.object({
      owners: z.array(ownerMasterSchema).optional(),
      institutions: z.array(institutionMasterSchema).optional(),
      instrumentTypes: z.array(namedMasterItemSchema).optional(),
    }).strict()
  
  const validateRequest = (schema, source = 'body') => (request, response, next) => {
      const result = schema.safeParse(request[source] || {})
      if (!result.success) {
        response.status(400).json({
          message: 'Request validation failed',
          requestId: request.requestId,
          issues: result.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        })
        return
      }
  
      if (source === 'query') {
        Object.keys(request.query).forEach((key) => {
          delete request.query[key]
        })
        Object.assign(request.query, result.data)
      } else {
        request[source] = result.data
      }
      next()
    }
  
  const sanitizeDepositWritePayload = (payload = {}) => {
      const parsed = depositWriteBodySchema.parse(payload)
      const sanitized = { ...parsed }
      delete sanitized.ownerUserId
      delete sanitized.createdByUserId
      delete sanitized.updatedByUserId
      delete sanitized.createdAt
      delete sanitized.updatedAt
      delete sanitized._id
      delete sanitized.__v
      delete sanitized.isDeleted
      delete sanitized.deletedAt
      return sanitized
    }

  const sanitizeDepositUpdatePayload = (payload = {}) => {
      const parsed = depositUpdateBodySchema.parse(payload)
      const sanitized = { ...parsed }
      delete sanitized.id
      delete sanitized.parentInvestmentId
      delete sanitized.srNo
      delete sanitized.isDeleted
      return sanitized
    }
  
  const sanitizeRestoredDepositPayload = (payload = {}) => {
      const sanitized = { ...depositWriteBodySchemaBase.parse(payload) }
      delete sanitized.ownerUserId
      delete sanitized._id
      delete sanitized.__v
      return sanitized
    }

  return {
    optionalTextField,
    numericFormField,
    booleanField,
    idParamSchema,
    ownerScopedQuerySchema,
    taxQuerySchema,
    importQuerySchema,
    googleAuthBodySchema,
    googleRedirectAuthBodySchema,
    shareCreateBodySchema,
    allocationSchema,
    salaryUnavailableSchema,
    salaryInvestmentAllocationSchema,
    salarySavingBodySchema,
    backupTimestampField,
    salarySavingBackupSchema,
    cashSettlementSchema,
    interestPayoutOverrideSchema,
    depositWriteBodySchema,
    depositCompleteUpdateBodySchema,
    depositWriteBodySchemaBase,
    depositCreateBodySchema,
    depositUpdateBodySchema,
    investmentRenewalAllocationSchema,
    investmentRenewalBodySchema,
    namedMasterItemSchema,
    ownerMasterSchema,
    institutionMasterSchema,
    masterDataBodySchema,
    validateRequest,
    sanitizeDepositWritePayload,
    sanitizeDepositUpdatePayload,
    sanitizeRestoredDepositPayload,
    validateDepositFinancialFields,
    mergeDepositUpdate,
  }
}
