const AI_REQUEST_TIMEOUT_MS = 25_000
const AI_HEALTH_TIMEOUT_MS = 3_000
const MAX_MATURITY_BUCKETS = 18
const MAX_INSTRUMENT_TYPES = 12
const MAX_TOP_HOLDINGS = 8

const getAiPlatformConfig = () => ({
  baseUrl: String(process.env.SERVER_AI_PLATFORM_URL || '').trim().replace(/\/+$/, ''),
  apiKey: String(process.env.SERVER_AI_PLATFORM_API_KEY || '').trim(),
})

const fetchWithTimeout = async (url, options, timeoutMs) => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

const isConfigured = ({ baseUrl, apiKey }) => Boolean(baseUrl && apiKey)

const toFiniteNumber = (value) => {
  const number = Number(value)
  return Number.isFinite(number) ? number : 0
}

const roundCurrency = (value) => Math.round(value * 100) / 100

const toValidDate = (value) => {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * Build a bounded, privacy-conscious portfolio summary for the AI provider.
 * The database query is capped at 150 records; the prompt receives aggregates
 * plus at most eight representative holdings rather than every raw record.
 */
export const buildResearchDepositFilter = (ownerUserId, holderName = '') => ({
  ownerUserId,
  isDeleted: { $ne: true },
  ...(String(holderName || '').trim() ? { holderName: String(holderName).trim() } : {}),
})

export const buildResearchPortfolioSummary = (deposits, asOf = new Date()) => {
  const instrumentTotals = new Map()
  const maturityTotals = new Map()
  const normalizedAsOf = toValidDate(asOf) || new Date()
  const dateParts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(normalizedAsOf)
  const datePart = (type) => dateParts.find((part) => part.type === type)?.value || ''
  const asOfDate = `${datePart('year')}-${datePart('month')}-${datePart('day')}`
  const asOfDay = Date.parse(`${asOfDate}T00:00:00.000Z`)
  const normalizedHoldings = deposits.map((deposit) => {
    const principalAmount = Math.max(0, toFiniteNumber(deposit.principalAmount))
    const annualInterestRatePercent = toFiniteNumber(deposit.interestRate)
    const instrumentType = String(deposit.instrumentType || 'Unspecified').slice(0, 40)
    const status = String(deposit.status || 'Unknown').slice(0, 24)
    const normalizedStatus = status.toLowerCase()
    const closureDate = toValidDate(deposit.closureDate)
    const isClosed = Boolean(closureDate)
      || /^(closed|matured|redeemed|withdrawn|cancelled|canceled|terminated)$/.test(normalizedStatus)
    const maturityDate = toValidDate(deposit.maturityDate)
    const maturityDay = maturityDate
      ? Date.UTC(maturityDate.getUTCFullYear(), maturityDate.getUTCMonth(), maturityDate.getUTCDate())
      : null
    const isPastMaturity = !isClosed && maturityDay !== null && maturityDay < asOfDay

    const instrument = instrumentTotals.get(instrumentType) || { count: 0, principalAmount: 0 }
    instrument.count += 1
    instrument.principalAmount += principalAmount
    instrumentTotals.set(instrumentType, instrument)

    if (!isClosed && maturityDate && !isPastMaturity) {
      const month = maturityDate.toISOString().slice(0, 7)
      const maturity = maturityTotals.get(month) || { count: 0, principalAmount: 0 }
      maturity.count += 1
      maturity.principalAmount += principalAmount
      maturityTotals.set(month, maturity)
    }

    return {
      instrumentType, principalAmount, annualInterestRatePercent,
      maturityMonth: maturityDate ? maturityDate.toISOString().slice(0, 7) : null,
      status, isClosed, isPastMaturity,
      payoutMode: String(deposit.payoutMode || '').slice(0, 24),
      tdsPercent: toFiniteNumber(deposit.tdsPercent),
    }
  })

  const totalPrincipalAmount = normalizedHoldings.reduce((sum, item) => sum + item.principalAmount, 0)
  const weightedRateNumerator = normalizedHoldings.reduce(
    (sum, item) => sum + item.principalAmount * item.annualInterestRatePercent, 0,
  )
  const rates = normalizedHoldings.map((item) => item.annualInterestRatePercent).filter((rate) => rate > 0)
  const instrumentBreakdown = [...instrumentTotals.entries()]
    .map(([instrumentType, totals]) => ({
      instrumentType, holdingCount: totals.count, principalAmount: roundCurrency(totals.principalAmount),
    }))
    .sort((a, b) => b.principalAmount - a.principalAmount)
  const cappedInstrumentBreakdown = instrumentBreakdown.slice(0, MAX_INSTRUMENT_TYPES)
  if (instrumentBreakdown.length > MAX_INSTRUMENT_TYPES) {
    const omitted = instrumentBreakdown.slice(MAX_INSTRUMENT_TYPES)
    cappedInstrumentBreakdown.push({
      instrumentType: 'Other instrument types',
      holdingCount: omitted.reduce((sum, item) => sum + item.holdingCount, 0),
      principalAmount: roundCurrency(omitted.reduce((sum, item) => sum + item.principalAmount, 0)),
    })
  }

  const maturityLadder = [...maturityTotals.entries()]
    .sort(([monthA], [monthB]) => monthA.localeCompare(monthB))
    .map(([month, totals]) => ({
      month, holdingCount: totals.count, principalAmount: roundCurrency(totals.principalAmount),
    }))
  const cappedMaturityLadder = maturityLadder.slice(0, MAX_MATURITY_BUCKETS)
  if (maturityLadder.length > MAX_MATURITY_BUCKETS) {
    const omitted = maturityLadder.slice(MAX_MATURITY_BUCKETS)
    cappedMaturityLadder.push({
      month: 'Later upcoming maturities (combined)',
      holdingCount: omitted.reduce((sum, item) => sum + item.holdingCount, 0),
      principalAmount: roundCurrency(omitted.reduce((sum, item) => sum + item.principalAmount, 0)),
    })
  }

  const closedHoldings = normalizedHoldings.filter((item) => item.isClosed)
  const pastMaturityHoldings = normalizedHoldings.filter((item) => item.isPastMaturity)
  const activeHoldings = normalizedHoldings.filter((item) => !item.isClosed)
  const topHoldings = [...normalizedHoldings]
    .sort((a, b) => b.principalAmount - a.principalAmount)
    .slice(0, MAX_TOP_HOLDINGS)
    .map(({ instrumentType, principalAmount, annualInterestRatePercent, maturityMonth, status, payoutMode, tdsPercent }) => ({
      instrumentType, principalAmount: roundCurrency(principalAmount), annualInterestRatePercent,
      maturityMonth, status, payoutMode, tdsPercent,
    }))

  return {
    asOfDate,
    currency: 'INR',
    recordsAnalyzed: normalizedHoldings.length,
    totalPrincipalAmount: roundCurrency(totalPrincipalAmount),
    weightedAverageAnnualInterestRatePercent: totalPrincipalAmount > 0
      ? Math.round((weightedRateNumerator / totalPrincipalAmount) * 100) / 100
      : null,
    lowestAnnualInterestRatePercent: rates.length ? Math.min(...rates) : null,
    highestAnnualInterestRatePercent: rates.length ? Math.max(...rates) : null,
    activeHoldingsCount: activeHoldings.length,
    closedHoldings: {
      holdingCount: closedHoldings.length,
      principalAmount: roundCurrency(closedHoldings.reduce((sum, item) => sum + item.principalAmount, 0)),
    },
    pastMaturityNotMarkedClosed: {
      holdingCount: pastMaturityHoldings.length,
      principalAmount: roundCurrency(pastMaturityHoldings.reduce((sum, item) => sum + item.principalAmount, 0)),
    },
    holdingsWithoutMaturityDate: activeHoldings.filter((item) => !item.maturityMonth).length,
    upcomingMaturityLadder: cappedMaturityLadder,
    instrumentBreakdown: cappedInstrumentBreakdown,
    largestHoldings: topHoldings,
    note: deposits.length >= 150
      ? 'Summary is based on the first 150 matching portfolio records.'
      : 'Summary includes all matching portfolio records returned by the database.',
  }
}

export const registerAiRoutes = (app, dependencies) => {
  const { Deposit, requireAuth, resolvePortfolioContext, validateRequest, rateLimit, ipKeyGenerator, z } = dependencies
  const config = getAiPlatformConfig()
  const aiRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (request) => request.sessionUser?.id
      ? `user:${request.sessionUser.id}`
      : `ip:${ipKeyGenerator(request.ip)}`,
    message: { message: 'AI research limit reached. Try again later.' },
  })

  app.get('/api/ai/health', async (_request, response) => {
    if (!isConfigured(config)) {
      response.status(503).json({ available: false })
      return
    }
    try {
      const healthResponse = await fetchWithTimeout(
        `${config.baseUrl}/health`,
        { method: 'GET', headers: { Accept: 'application/json' } },
        AI_HEALTH_TIMEOUT_MS,
      )
      if (!healthResponse.ok) {
        response.status(503).json({ available: false })
        return
      }
      const health = await healthResponse.json().catch(() => ({}))
      response.status(200).json({
        available: health.status === 'ok',
        service: health.service || 'ai-execution-platform',
      })
    } catch {
      response.status(503).json({ available: false })
    }
  })

  app.post(
    '/api/ai/investment-research',
    aiRateLimiter,
    requireAuth,
    validateRequest(z.object({
      ownerUserId: z.string().trim().min(1).max(120).optional(),
      holderName: z.string().trim().min(1).max(120).optional(),
    }).strict(), 'query'),
    resolvePortfolioContext,
    validateRequest(z.object({ question: z.string().trim().max(500).optional() }).strict()),
    async (request, response) => {
      if (!isConfigured(config)) {
        response.status(503).json({ message: 'AI research is not configured on the server.' })
        return
      }
      try {
        const deposits = await Deposit.find(buildResearchDepositFilter(
          request.portfolioContext.ownerUserId,
          request.query?.holderName,
        )).select({
          instrumentType: 1, principalAmount: 1, interestRate: 1,
          maturityDate: 1, closureDate: 1, status: 1,
          payoutMode: 1, tdsPercent: 1,
        }).limit(150).lean()

        if (!deposits.length) {
          response.status(400).json({ message: 'Add at least one investment before requesting AI research.' })
          return
        }

        // Send bounded aggregates and a few representative holdings, never raw
        // documents or account/holder identifiers, notes, branches, or record IDs.
        const portfolioSummary = buildResearchPortfolioSummary(deposits)
        const question = String(request.body?.question || '').trim()
        const systemPrompt = [
          'You are YieldFlow, an educational fixed-income portfolio research assistant for an Indian investor.',
          'Use only supplied portfolio facts for portfolio-specific conclusions. Never invent current rates, RBI announcements, market prices, tax provisions, citations, sources, or dates. No live market-data or web connection is available.',
          'The asOfDate in the supplied summary is the analysis date. Discuss only upcomingMaturityLadder as future cash flows. Never describe past maturities as upcoming or closed holdings as future reinvestment needs.',
          'Treat pastMaturityNotMarkedClosed as records needing status verification, not as confirmed available cash. Treat closedHoldings separately and do not assume proceeds remain available.',
          'Tax accuracy rules: 54EC bonds provide a conditional capital-gains exemption subject to statutory requirements; do not call their interest tax-exempt. Interest on 54EC bonds is generally taxable; no-TDS treatment does not mean tax-free. NSC accrued interest is generally taxable; any deduction for deemed reinvestment depends on the investor, tax regime, and applicable limits. Do not give definitive personal tax advice. Flag issuer/issue-specific terms and current law for verification.',
          'Review concentration, future maturity timing, liquidity, rate sensitivity, payout mode, and data gaps. Separate observations from assumptions and label anything that cannot be established from the supplied fields.',
          'Do not issue guaranteed-return claims or personalized buy/sell orders. Suggest practical questions for a qualified financial or tax professional. Never request or infer account numbers, holder identity, or confidential details.',
          'The supplied context is an aggregate summary, not a complete ledger. Do not infer holdings, cash availability, tax eligibility, or product terms that are not present.',
          'Keep the answer to 600 words or fewer, use at most one compact table, and avoid repeating every data point. Finish with a short What to verify next checklist.',
        ].join(' ')
        const userPrompt = [
          question ? `Investor question: ${question}` : 'Review this fixed-income portfolio and identify useful considerations.',
          'Compact portfolio summary (INR):',
          JSON.stringify(portfolioSummary),
          'Return concise, readable Markdown. Begin with a short scope note about unavailable live market data.',
        ].join('\n\n')

        const aiResponse = await fetchWithTimeout(
          `${config.baseUrl}/v1/execute`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${config.apiKey}`,
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              provider: 'groq',
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              options: { temperature: 0.2, maxTokens: 1800 },
              metadata: { application: 'yieldflow', operation: 'investment-research' },
            }),
          },
          AI_REQUEST_TIMEOUT_MS,
        )
        if (!aiResponse.ok) {
          response.status(aiResponse.status === 429 ? 429 : 502).json({
            message: 'The AI research service could not complete this request. Please try again shortly.',
          })
          return
        }
        const result = await aiResponse.json()
        const reply = String(result.reply || '').trim()
        if (!reply) {
          response.status(502).json({ message: 'The AI service returned an empty response.' })
          return
        }
        response.json({
          reply,
          provider: result.provider || 'groq',
          model: result.model || '',
          generatedAt: new Date().toISOString(),
          marketDataStatus: 'live_market_data_not_connected',
        })
      } catch (error) {
        const timedOut = error?.name === 'AbortError'
        response.status(timedOut ? 504 : 502).json({
          message: timedOut ? 'AI research timed out. Please try again.' : 'AI research is temporarily unavailable.',
        })
      }
    },
  )
}
