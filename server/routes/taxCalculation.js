export const registerTaxCalculationRoutes = (app, dependencies) => {
  const {
    Deposit,
    buildTaxEstimationInvestmentInput,
    generateOwnerWiseFYTaxSummary,
    getMasterData,
    normalizeDepositDoc,
    parseFinancialYearLabel,
    requireAuth,
    resolvePortfolioContext,
    taxQuerySchema,
    validateRequest,
    writeRateLimiter,
    z,
  } = dependencies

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

      let versionPayload
      try {
        versionPayload = await versionResponse.json()
      } catch {
        response.status(502).json({
          code: 'TAX_API_VERSION_UNAVAILABLE',
          message: 'The tax calculation service returned an unreadable rule-version response.',
          fy: fy.label,
          interestSummary: ownerSummary,
          accountingBasis,
          taxableInterestUsed: depositInterestAmount,
        })
        return
      }
      if (!versionPayload || !Array.isArray(versionPayload.rules)) {
        response.status(502).json({
          code: 'TAX_API_VERSION_UNAVAILABLE',
          message: 'The tax calculation service returned an invalid rule-version response.',
          fy: fy.label,
          interestSummary: ownerSummary,
          accountingBasis,
          taxableInterestUsed: depositInterestAmount,
        })
        return
      }
      const selectedRules = versionPayload.rules.find((rule) => rule && rule.fy === fy.label);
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
}
