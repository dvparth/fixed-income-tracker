export const registerPortfolioRoutes = (app, dependencies) => {
  const {
    Deposit,
    MasterData,
    SalarySaving,
    mongoose,
    buildBranchRenameEffects,
    buildMasterRenameMap,
    buildTaxEstimationInvestmentInput,
    canonicalizeDepositAgainstMasterData,
    crypto,
    emptyMasterData,
    findMasterReferenceViolations,
    generateOwnerWiseFYTaxSummary,
    getMasterData,
    idParamSchema,
    lockPortfolioForMutation,
    masterDataBodySchema,
    normalizeDepositDoc,
    normalizeMasterData,
    ownerScopedQuerySchema,
    parseFinancialYearLabel,
    propagateMasterRenames,
    reconcileDepositsWithMasterData,
    requireAuth,
    requirePortfolioWriteAccess,
    resolvePortfolioContext,
    salarySavingBodySchema,
    taxQuerySchema,
    validateRequest,
    writeAdminAuditLog,
    writeRateLimiter,
    z
  } = dependencies

  const normalizeSalarySaving = (saving, investmentById = new Map()) => {
    const unavailable = Array.isArray(saving.unavailable) ? saving.unavailable : []
    const investmentAllocations = Array.isArray(saving.investmentAllocations)
      ? saving.investmentAllocations
      : []
    const unavailableAmount = unavailable.reduce((sum, item) => sum + Number(item.amount || 0), 0)
    const allocationsWithHistory = investmentAllocations.map((item) => {
      const investment = investmentById.get(item.investmentId)
      const isHistorical = Boolean(
        item.isHistorical ||
        (investmentById.size > 0 &&
          (!investment || String(investment.status || '').toLowerCase() === 'closed'))
      )
      return {
        ...item,
        isHistorical,
        investmentLabel: investment?.label || 'Archived or removed investment',
        investmentDate: investment?.investmentDate || '',
        investmentStatus: investment?.status || '',
        parentInvestmentId: investment?.parentInvestmentId || '',
        parentInvestmentLabel: investmentById.get(investment?.parentInvestmentId)?.label || '',
      }
    })
    const investedAmount = allocationsWithHistory.reduce(
      (sum, item) => sum + (item.isHistorical ? 0 : Number(item.amount || 0)),
      0,
    )
    const historicalAmount = allocationsWithHistory.reduce(
      (sum, item) => sum + (item.isHistorical ? Number(item.amount || 0) : 0),
      0,
    )
    return {
      ...saving,
      unavailable,
      investmentAllocations: allocationsWithHistory,
      unavailableAmount,
      investedAmount,
      historicalAmount,
      remainingAmount: Math.max(Number(saving.amount || 0) - unavailableAmount - investedAmount, 0),
    }
  }

  const normalizeSalarySavingForOwner = async (saving, ownerUserId) => {
    const investmentIds = [...new Set(
      (saving.investmentAllocations || []).map((allocation) => allocation.investmentId),
    )]
    const investments = investmentIds.length > 0
      ? await Deposit.find({ ownerUserId, id: { $in: investmentIds } }).lean()
      : []
    const investmentById = new Map(investments.map((investment) => [investment.id, {
      status: investment.status,
      label: `${investment.bankName || 'Investment'} · ${investment.accountNumber || investment.id}`,
      investmentDate: investment.investmentDate,
      parentInvestmentId: investment.parentInvestmentId,
    }]))
    investmentById.forEach((investment) => {
      investment.parentInvestmentLabel = investmentById.get(investment.parentInvestmentId)?.label || ''
    })
    return normalizeSalarySaving(saving, investmentById)
  }

  const sanitizeSalarySavingPayload = async (payload, ownerUserId, excludedSavingId = '', session = null) => {
    const parsed = salarySavingBodySchema.parse(payload)
    const unavailable = (parsed.unavailable || []).map((item) => ({
      id: item.id || crypto.randomUUID(), amount: item.amount, reason: item.reason,
    }))
    const submittedAllocations = (parsed.investmentAllocations || []).map((item) => ({
      id: item.id || crypto.randomUUID(), investmentId: item.investmentId, amount: item.amount,
    }))
    const existingSaving = excludedSavingId
      ? await (session
        ? SalarySaving.findOne({ ownerUserId, id: excludedSavingId }).session(session).lean()
        : SalarySaving.findOne({ ownerUserId, id: excludedSavingId }).lean())
      : null
    const existingInvestmentIds = (existingSaving?.investmentAllocations || []).map((item) => item.investmentId)
    const investmentIds = [...new Set([
      ...submittedAllocations.map((item) => item.investmentId),
      ...existingInvestmentIds,
    ])]
    const investments = investmentIds.length > 0
      ? await (session
        ? Deposit.find({
          ownerUserId,
          id: { $in: investmentIds },
          isDeleted: { $ne: true },
        }).session(session).lean()
        : Deposit.find({
          ownerUserId,
          id: { $in: investmentIds },
          isDeleted: { $ne: true },
        }).lean())
      : []
    const investmentsById = new Map(investments.map((investment) => [investment.id, investment]))
    const unavailableInvestment = submittedAllocations.find((allocation) =>
      String(investmentsById.get(allocation.investmentId)?.status || '').toLowerCase() === 'closed',
    )
    if (unavailableInvestment) {
      throw new Error('Closed investments are history only and cannot receive new salary allocations.')
    }
    const submittedInvestmentIds = new Set(submittedAllocations.map((item) => item.investmentId))
    const historicalAllocations = (existingSaving?.investmentAllocations || []).filter((item) => {
      const investment = investmentsById.get(item.investmentId)
      return !submittedInvestmentIds.has(item.investmentId) &&
        (!investment || String(investment.status || '').toLowerCase() === 'closed' || item.isHistorical)
    })
    const investmentAllocations = [...submittedAllocations, ...historicalAllocations]
    const currentAllocations = submittedAllocations
    const allocated = [
      ...unavailable,
      ...currentAllocations,
    ].reduce((sum, item) => sum + Number(item.amount || 0), 0)
    if (allocated > parsed.amount + 0.0001) {
      throw new Error('Invested and unavailable amounts cannot exceed the monthly savings amount.')
    }
    const submittedIds = [...new Set(submittedAllocations.map((item) => item.investmentId))]
    if (submittedIds.length > 0 && submittedIds.some((investmentId) => !investmentsById.has(investmentId))) {
        throw new Error('One or more selected investments are unavailable.')
    }
    const activeInvestmentIds = submittedIds.filter((investmentId) =>
      String(investmentsById.get(investmentId)?.status || '').toLowerCase() !== 'closed',
    )
    if (activeInvestmentIds.length > 0) {
      const otherSavings = await (session
        ? SalarySaving.find({
          ownerUserId,
          ...(excludedSavingId ? { id: { $ne: excludedSavingId } } : {}),
          'investmentAllocations.investmentId': { $in: activeInvestmentIds },
        }).session(session).lean()
        : SalarySaving.find({
          ownerUserId,
          ...(excludedSavingId ? { id: { $ne: excludedSavingId } } : {}),
          'investmentAllocations.investmentId': { $in: activeInvestmentIds },
        }).lean())
      const linkedByInvestment = new Map()
      otherSavings.forEach((saving) => (saving.investmentAllocations || []).forEach((link) => {
        if (activeInvestmentIds.includes(link.investmentId)) {
          linkedByInvestment.set(link.investmentId, (linkedByInvestment.get(link.investmentId) || 0) + Number(link.amount || 0))
        }
      }))
      currentAllocations.forEach((link) => {
        linkedByInvestment.set(link.investmentId, (linkedByInvestment.get(link.investmentId) || 0) + Number(link.amount || 0))
      })
      const overAllocated = investments.find((investment) =>
        activeInvestmentIds.includes(investment.id) &&
        (linkedByInvestment.get(investment.id) || 0) > Number(investment.principalAmount || 0) + 0.0001,
      )
      if (overAllocated) {
        const linkedAmount = linkedByInvestment.get(overAllocated.id) || 0
        throw new Error(`Salary links for ${overAllocated.bankName || 'this investment'} cannot exceed its investment amount (${Number(overAllocated.principalAmount || 0)}). Currently linked: ${linkedAmount}.`)
      }
    }
    return { ...parsed, unavailable, investmentAllocations }
  }

  app.get('/api/deposits', requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    const [deposits, masterData] = await Promise.all([
      Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean(),
      getMasterData(request.portfolioContext.ownerUserId, {
        createIfMissing: request.portfolioContext.isOwner,
      }),
    ])
    response.json(
      deposits.map((deposit) =>
        canonicalizeDepositAgainstMasterData(normalizeDepositDoc(deposit), masterData),
      ),
    )
  })

  app.get('/api/salary-savings', requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    const [savings, investments] = await Promise.all([
      SalarySaving.find({ ownerUserId: request.portfolioContext.ownerUserId }).sort({ salaryMonth: -1 }).lean(),
      Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId, isDeleted: { $ne: true } }).lean(),
    ])
    const investmentById = new Map(investments.map((item) => [item.id, {
      status: item.status,
      label: `${item.bankName || 'Investment'} · ${item.accountNumber || item.id}`,
      investmentDate: item.investmentDate,
      parentInvestmentId: item.parentInvestmentId,
    }]))
    investmentById.forEach((investment) => {
      investment.parentInvestmentLabel = investmentById.get(investment.parentInvestmentId)?.label || ''
    })
    response.json(savings.map((saving) => normalizeSalarySaving(saving, investmentById)))
  })

  app.post('/api/salary-savings', writeRateLimiter, requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(salarySavingBodySchema), async (request, response) => {
    try {
      let created
      const savingId = `salary-${crypto.randomUUID()}`
      if (mongoose.connection.readyState === 1) {
        const session = await mongoose.startSession()
        try {
          await session.withTransaction(async () => {
            await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
            const payload = await sanitizeSalarySavingPayload(
              request.body,
              request.portfolioContext.ownerUserId,
              '',
              session,
            )
            ;[created] = await SalarySaving.create([{
              ...payload,
              id: savingId,
              ownerUserId: request.portfolioContext.ownerUserId,
              createdByUserId: request.sessionUser.id,
              updatedByUserId: request.sessionUser.id,
            }], { session })
            await writeAdminAuditLog({
              actor: request.sessionUser,
              action: 'admin.salarySaving.create',
              targetType: 'salarySaving',
              targetRecordId: created.id,
              targetOwnerUserId: request.portfolioContext.ownerUserId,
              after: created.toObject(),
              session,
              operationKey: `salary:create:${request.requestId}`,
            })
          })
        } finally {
          await session.endSession()
        }
      } else {
        const payload = await sanitizeSalarySavingPayload(request.body, request.portfolioContext.ownerUserId)
        created = await SalarySaving.create({
          ...payload,
          id: savingId,
          ownerUserId: request.portfolioContext.ownerUserId,
          createdByUserId: request.sessionUser.id,
          updatedByUserId: request.sessionUser.id,
        })
        await writeAdminAuditLog({
          actor: request.sessionUser,
          action: 'admin.salarySaving.create',
          targetType: 'salarySaving',
          targetRecordId: created.id,
          targetOwnerUserId: request.portfolioContext.ownerUserId,
          after: created.toObject(),
          operationKey: `salary:create:${request.requestId}`,
        })
      }
      response.status(201).json(await normalizeSalarySavingForOwner(created.toObject(), request.portfolioContext.ownerUserId))
    } catch (error) {
      response.status(error?.code === 11000 ? 409 : 400).json({ message: error?.code === 11000 ? 'A savings record already exists for this month.' : error.message })
    }
  })

  app.put('/api/salary-savings/:id', writeRateLimiter, requireAuth, validateRequest(idParamSchema, 'params'), validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(salarySavingBodySchema), async (request, response) => {
    try {
      let updated
      if (mongoose.connection.readyState === 1) {
        const session = await mongoose.startSession()
        try {
          await session.withTransaction(async () => {
            await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
            const payload = await sanitizeSalarySavingPayload(
              request.body,
              request.portfolioContext.ownerUserId,
              request.params.id,
              session,
            )
            updated = await SalarySaving.findOneAndUpdate(
              { id: request.params.id, ownerUserId: request.portfolioContext.ownerUserId },
              { ...payload, updatedByUserId: request.sessionUser.id },
              { returnDocument: 'after', runValidators: true, session },
            ).lean()
            if (updated) {
              await writeAdminAuditLog({
                actor: request.sessionUser,
                action: 'admin.salarySaving.update',
                targetType: 'salarySaving',
                targetRecordId: request.params.id,
                targetOwnerUserId: request.portfolioContext.ownerUserId,
                after: updated,
                session,
                operationKey: `salary:update:${request.requestId}`,
              })
            }
          })
        } finally {
          await session.endSession()
        }
      } else {
        const payload = await sanitizeSalarySavingPayload(request.body, request.portfolioContext.ownerUserId, request.params.id)
        updated = await SalarySaving.findOneAndUpdate(
          { id: request.params.id, ownerUserId: request.portfolioContext.ownerUserId },
          { ...payload, updatedByUserId: request.sessionUser.id },
          { returnDocument: 'after', runValidators: true },
        ).lean()
        if (updated) {
          await writeAdminAuditLog({
            actor: request.sessionUser,
            action: 'admin.salarySaving.update',
            targetType: 'salarySaving',
            targetRecordId: request.params.id,
            targetOwnerUserId: request.portfolioContext.ownerUserId,
            after: updated,
            operationKey: `salary:update:${request.requestId}`,
          })
        }
      }
      if (!updated) {
        response.status(404).json({ message: 'Salary savings record not found' })
        return
      }
      response.json(await normalizeSalarySavingForOwner(updated, request.portfolioContext.ownerUserId))
    } catch (error) {
      response.status(error?.code === 11000 ? 409 : 400).json({ message: error?.code === 11000 ? 'A savings record already exists for this month.' : error.message })
    }
  })

  app.get('/api/master-data', requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    response.json(
      await getMasterData(request.portfolioContext.ownerUserId, {
        createIfMissing: request.portfolioContext.isOwner,
      }),
    )
  })

  app.get('/api/tax-estimation', requireAuth, validateRequest(taxQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    const fy = parseFinancialYearLabel(String(request.query.fy || ''))
    const [deposits, masterData] = await Promise.all([
      Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId, isDeleted: { $ne: true } }).lean(),
      getMasterData(request.portfolioContext.ownerUserId, {
        createIfMissing: request.portfolioContext.isOwner,
      }),
    ])

    const summary = generateOwnerWiseFYTaxSummary(
      deposits.map((deposit) => buildTaxEstimationInvestmentInput(normalizeDepositDoc(deposit))),
      fy,
      masterData.owners || [],
    )

    response.json(summary)
  })


  const taxCalculationBodySchema = z.object({
    // Optional legacy fields are accepted for cached older clients but ignored;
    // the authoritative values always come from the saved owner master profile.
    age: z.number().int().min(0).max(120).optional(),
    residentialStatus: z.literal('resident').optional(),
    accountingBasis: z.enum(['accrual', 'cash']),
    regime: z.enum(['new', 'old', 'both']).default('both'),
    income: z.object({
      salary: z.number().min(0).optional(),
      otherIncome: z.number().min(0).optional(),
      savingsInterest: z.number().min(0).optional(),
      businessIncome: z.number().min(0).optional(),
      dividendIncome: z.number().min(0).optional(),
      familyPension: z.number().min(0).optional(),
      employerNps: z.number().min(0).optional(),
      basicSalary: z.number().min(0).optional(),
      professionalTax: z.number().min(0).optional(),
      houseProperty: z.object({
        selfOccupiedInterest: z.number().min(0).optional(),
        letOut: z.object({
          annualRent: z.number().min(0),
          municipalTaxes: z.number().min(0).optional(),
          interest: z.number().min(0).optional(),
        }).strict().optional(),
      }).strict().optional(),
      capitalGains: z.object({
        stcgEquity: z.number().min(0).optional(),
        ltcgEquity: z.number().min(0).optional(),
        ltcgOther: z.number().min(0).optional(),
        stcgOther: z.number().min(0).optional(),
      }).strict().optional(),
    }).strict().default({}),
    deductions: z.object({
      sec80C: z.number().min(0).optional(),
      sec80CCD1B: z.number().min(0).optional(),
      sec80D: z.object({
        self: z.number().min(0).optional(),
        parents: z.number().min(0).optional(),
        parentsSenior: z.boolean().optional(),
        preventiveCheckup: z.number().min(0).optional(),
      }).strict().optional(),
      sec80E: z.number().min(0).optional(),
      sec80U: z.number().min(0).optional(),
      sec80DD: z.number().min(0).optional(),
      other: z.number().min(0).optional(),
    }).strict().default({}),
    hra: z.object({
      basic: z.number().min(0),
      da: z.number().min(0).optional(),
      hraReceived: z.number().min(0),
      rentPaid: z.number().min(0),
      metro: z.boolean(),
    }).strict().optional(),
  }).strict();

  const taxCalculationQuerySchema = taxQuerySchema.extend({
    fy: z.string().regex(/^\d{4}-\d{2}$/).refine((value) => {
      const [start, end] = value.split('-').map(Number);
      return Number.isInteger(start) && Number.isInteger(end) && end === (start + 1) % 100;
    }, 'Financial year must be in YYYY-YY format with consecutive years.'),
    ownerName: z.string().trim().min(1).max(120),
  }).strict();

  app.post(
    '/api/tax-calculation',
    writeRateLimiter,
    requireAuth,
    validateRequest(taxCalculationQuerySchema, 'query'),
    resolvePortfolioContext,
    validateRequest(taxCalculationBodySchema),
    async (request, response) => {
      const fy = parseFinancialYearLabel(String(request.query.fy || ''));
      const selectedOwnerName = String(request.query.ownerName || '').trim();
      const [deposits, masterData] = await Promise.all([
        Deposit.find({
          ownerUserId: request.portfolioContext.ownerUserId,
          isDeleted: { $ne: true },
        }).lean(),
        getMasterData(request.portfolioContext.ownerUserId, {
          createIfMissing: request.portfolioContext.isOwner,
        }),
      ]);

      // Deliberately include closed investments. The selected-FY interest engine
      // clips each investment's accrual to the FY, including a future maturity
      // that falls after 31 March and a closure that occurred during this FY.
      const portfolioSummary = generateOwnerWiseFYTaxSummary(
        deposits.map((deposit) =>
          buildTaxEstimationInvestmentInput(normalizeDepositDoc(deposit)),
        ),
        fy,
        masterData.owners || [],
      );
      const ownerSummary = portfolioSummary.ownerWiseSummary.find(
        (owner) =>
          String(owner.ownerName || '').trim().toLowerCase() ===
          selectedOwnerName.toLowerCase(),
      );

      if (!ownerSummary) {
        response.status(404).json({
          code: 'OWNER_TAX_DATA_NOT_FOUND',
          message: 'No investments with usable interest data were found for this owner and financial year.',
          fy: fy.label,
        });
        return;
      }

      const ownerProfile = (masterData.owners || []).find((owner) => {
        const names = [owner.name, ...(owner.aliases || [])]
        return names.some((name) => String(name || '').trim().toLowerCase() ===
          String(ownerSummary.ownerName || '').trim().toLowerCase())
      })
      if (!ownerProfile || !ownerProfile.residentialStatus ||
          (!ownerProfile.isHuf && (ownerProfile.age === null || ownerProfile.age === undefined))) {
        response.status(422).json({
          code: 'TAX_PROFILE_INCOMPLETE',
          message: 'Complete this owner’s tax profile in Masters: answer whether the owner is an HUF, select residential tax status, and enter age for an Individual.',
          fy: fy.label,
          interestSummary: ownerSummary,
        })
        return
      }
      if (ownerProfile.isHuf) {
        response.status(422).json({
          code: 'UNSUPPORTED_HUF_TAX_CALCULATION',
          message: 'The current free tax calculation service supports Individual calculations only. The HUF profile is saved, but this service cannot calculate HUF tax yet.',
          fy: fy.label,
          interestSummary: ownerSummary,
        })
        return
      }
      if (ownerProfile.residentialStatus !== 'resident') {
        response.status(422).json({
          code: 'UNSUPPORTED_RESIDENTIAL_STATUS',
          message: 'The current free tax calculation service supports Resident Individuals only. It cannot yet calculate tax for Resident but Not Ordinarily Resident or Non-Resident taxpayers.',
          fy: fy.label,
          interestSummary: ownerSummary,
        })
        return
      }

      const accountingBasis = request.body.accountingBasis;
      const depositInterestAmount = Number(
        accountingBasis === 'cash'
          ? ownerSummary.totalEstimatedInterestPaid || 0
          : ownerSummary.totalEstimatedInterestAccrued || 0,
      );

      const providerBaseUrl = 'https://ca.lsync.io/api/public/calc';
      let versionResponse;
      try {
        versionResponse = await fetch(`${providerBaseUrl}/version`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
        });
      } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        response.status(timedOut ? 504 : 502).json({
          code: timedOut ? 'TAX_API_TIMEOUT' : 'TAX_API_UNAVAILABLE',
          message: timedOut
            ? 'The tax calculation service took too long to respond while checking its rule versions. Please try again.'
            : 'The tax calculation service is temporarily unreachable. Please try again later.',
          fy: fy.label,
          interestSummary: ownerSummary,
          accountingBasis,
          taxableInterestUsed: depositInterestAmount,
        });
        return;
      }
      if (!versionResponse.ok) {
        response.status(502).json({
          code: 'TAX_API_VERSION_UNAVAILABLE',
          message: 'The free tax calculation API could not verify its current rule versions.',
          fy: fy.label,
          interestSummary: ownerSummary,
          accountingBasis,
          taxableInterestUsed: depositInterestAmount,
        });
        return;
      }

      const versionPayload = await versionResponse.json();
      const selectedRules = (versionPayload.rules || []).find((rule) => rule.fy === fy.label);
      // Allow provisional/unverified provider rules when the user explicitly wants
      // to inspect the API result. The response and UI label the result clearly.
      const apiRequest = {
        fy: fy.label,
        age: ownerProfile.age,
        regime: request.body.regime,
        income: {
          ...request.body.income,
          depositInterest: depositInterestAmount,
        },
        deductions: request.body.deductions,
        ...(request.body.hra ? { hra: request.body.hra } : {}),
      };

      let calculationResponse;
      try {
        calculationResponse = await fetch(`${providerBaseUrl}/income-tax`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(apiRequest),
          signal: AbortSignal.timeout(15000),
        });
      } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        response.status(timedOut ? 504 : 502).json({
          code: timedOut ? 'TAX_API_TIMEOUT' : 'TAX_API_UNAVAILABLE',
          message: timedOut
            ? 'The tax calculation service took too long to calculate your tax. Please try again.'
            : 'The tax calculation service is temporarily unreachable. Please try again later.',
          fy: fy.label,
          interestSummary: ownerSummary,
          accountingBasis,
          taxableInterestUsed: depositInterestAmount,
        });
        return;
      }
      const calculationPayload = await calculationResponse.json().catch(() => null);
      if (
        !calculationResponse.ok ||
        calculationPayload?.ok !== true ||
        calculationPayload?.result?.fy !== fy.label
      ) {
        response.status(calculationResponse.status === 429 ? 429 : 502).json({
          code: calculationResponse.status === 429
            ? 'TAX_API_RATE_LIMITED'
            : 'TAX_API_CALCULATION_FAILED',
          message: calculationPayload?.error || 'The free tax calculation API did not return a valid result.',
          fy: fy.label,
          interestSummary: ownerSummary,
          accountingBasis,
          taxableInterestUsed: depositInterestAmount,
        });
        return;
      }

      response.json({
        fy: fy.label,
        ownerName: ownerSummary.ownerName,
        interestSummary: ownerSummary,
        accountingBasis,
        taxableInterestUsed: depositInterestAmount,
        provider: {
          name: 'LS Associates',
          engine: calculationPayload.engine,
          rulesVersion: calculationPayload.result?.rulesVersion,
          verified: calculationPayload.result?.verified === true && selectedRules?.verified === true,
          rulesVerified: selectedRules?.verified === true,
          source: selectedRules?.source || calculationPayload.result?.source || null,
          terms: calculationPayload.terms,
        },
        calculation: calculationPayload.result,
        taxBasis: `${accountingBasis === 'cash' ? 'Cash / receipt basis' : 'Accrual basis'} for investment interest; gross tax before TDS/TCS/advance-tax credits. No rupee TDS credit is inferred from a TDS percentage.`,
        privacy: {
          sentToProvider: [
            'financial year',
            'age from the saved owner profile',
            'selected tax regime',
            'non-identifying income and deduction amounts',
            'aggregate FY interest from the selected owner’s investments',
          ],
          excludedFromProvider: [
            'owner or holder name',
            'PAN',
            'account or certificate numbers',
            'bank and branch names',
            'investment IDs',
            'notes and other personal identifiers',
          ],
        },
      });
    },
  );

  app.put(
    '/api/master-data',
    writeRateLimiter,
    requireAuth,
    validateRequest(ownerScopedQuerySchema, 'query'),
    resolvePortfolioContext,
    requirePortfolioWriteAccess,
    validateRequest(masterDataBodySchema),
    async (request, response) => {
      const normalized = normalizeMasterData(request.body || {})
      const previous = await MasterData.findOne({
        ownerUserId: request.portfolioContext.ownerUserId,
      }).lean()
      const previousNormalized = previous ? normalizeMasterData(previous) : emptyMasterData
      const deposits = await Deposit.find({
        ownerUserId: request.portfolioContext.ownerUserId,
        isDeleted: { $ne: true },
      }).lean()
      const referenceViolations = findMasterReferenceViolations(
        deposits,
        previousNormalized,
        normalized,
      )

      if (referenceViolations.length > 0) {
        response.status(400).json({
          error: `Cannot delete referenced master data. ${referenceViolations.join(' ')}`,
        })
        return
      }

      const ownerRenameMap = buildMasterRenameMap(previousNormalized.owners || [], normalized.owners || [])
      const institutionRenameMap = buildMasterRenameMap(
        previousNormalized.institutions || [],
        normalized.institutions || [],
      )
      const instrumentTypeRenameMap = buildMasterRenameMap(
        previousNormalized.instrumentTypes || [],
        normalized.instrumentTypes || [],
      )
      const branchRenameEffects = buildBranchRenameEffects(
        previousNormalized.institutions || [],
        normalized.institutions || [],
      )
      const updated = await MasterData.findOneAndUpdate(
        { ownerUserId: request.portfolioContext.ownerUserId },
        {
          ownerUserId: request.portfolioContext.ownerUserId,
          ...normalized,
        },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      ).lean()
      const updatedNormalized = normalizeMasterData(updated)
      const renamedDepositCount = await propagateMasterRenames(
        request.portfolioContext.ownerUserId,
        {
          ownerRenameMap,
          institutionRenameMap,
          instrumentTypeRenameMap,
          branchRenameEffects,
        },
      )
      const reconciledDepositCount = await reconcileDepositsWithMasterData(
        request.portfolioContext.ownerUserId,
        updatedNormalized,
      )

      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: previous ? 'admin.masterData.update' : 'admin.masterData.create',
        targetType: 'masterData',
        targetRecordId: String(updated._id),
        targetOwnerUserId: request.portfolioContext.ownerUserId,
        before: previous ? previousNormalized : null,
        after: updatedNormalized,
        metadata:
          renamedDepositCount > 0 || reconciledDepositCount > 0
            ? {
                renamedDepositCount,
                reconciledDepositCount,
                ownerRenameMap,
                institutionRenameMap,
                instrumentTypeRenameMap,
                branchRenameEffects,
              }
            : undefined,
      })

      response.json({
        ...updatedNormalized,
        renameEffects: {
          owners: ownerRenameMap,
          institutions: institutionRenameMap,
          instrumentTypes: instrumentTypeRenameMap,
          branches: branchRenameEffects,
          renamedDepositCount,
          reconciledDepositCount,
        },
      })
    },
  )
}
