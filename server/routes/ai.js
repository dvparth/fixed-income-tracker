const AI_REQUEST_TIMEOUT_MS = 25_000
const AI_HEALTH_TIMEOUT_MS = 3_000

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

export const registerAiRoutes = (app, dependencies) => {
  const { Deposit, requireAuth, resolvePortfolioContext, validateRequest, rateLimit, z } = dependencies
  const config = getAiPlatformConfig()
  const aiRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (request) => request.sessionUser?.id || request.ip,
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
    validateRequest(z.object({ ownerUserId: z.string().trim().min(1).max(120).optional() }).strict(), 'query'),
    resolvePortfolioContext,
    validateRequest(z.object({
      question: z.string().trim().max(500).optional(),
    }).strict()),
    async (request, response) => {
      if (!isConfigured(config)) {
        response.status(503).json({ message: 'AI research is not configured on the server.' })
        return
      }

      try {
        const deposits = await Deposit.find({
          ownerUserId: request.portfolioContext.ownerUserId,
          isDeleted: { $ne: true },
        })
          .select({
            instrumentType: 1,
            principalAmount: 1,
            interestRate: 1,
            investmentDate: 1,
            maturityDate: 1,
            closureDate: 1,
            status: 1,
            payoutMode: 1,
            calculationFrequency: 1,
            tdsPercent: 1,
            tenureYears: 1,
            tenureMonths: 1,
            tenureDays: 1,
          })
          .limit(150)
          .lean()

        if (deposits.length === 0) {
          response.status(400).json({ message: 'Add at least one investment before requesting AI research.' })
          return
        }

        // Explicit allowlist: never send owner names, account identifiers, bank branch,
        // notes, record IDs, funding links, or other private metadata to the AI provider.
        const holdings = deposits.map((deposit) => ({
          instrumentType: String(deposit.instrumentType || 'Unspecified').slice(0, 80),
          principalAmount: Number(deposit.principalAmount || 0),
          annualInterestRatePercent: Number(deposit.interestRate || 0),
          investmentDate: String(deposit.investmentDate || ''),
          maturityDate: String(deposit.closureDate || deposit.maturityDate || ''),
          status: String(deposit.status || 'Unknown'),
          payoutMode: String(deposit.payoutMode || ''),
          calculationFrequency: String(deposit.calculationFrequency || ''),
          tdsPercent: Number(deposit.tdsPercent || 0),
          tenureYears: Number(deposit.tenureYears || 0),
          tenureMonths: Number(deposit.tenureMonths || 0),
          tenureDays: Number(deposit.tenureDays || 0),
        }))

        const principalTotal = holdings.reduce((sum, item) => sum + (Number.isFinite(item.principalAmount) ? item.principalAmount : 0), 0)
        const portfolioContext = {
          currency: 'INR',
          holdingCount: holdings.length,
          totalPrincipalAmount: Math.round(principalTotal * 100) / 100,
          holdings,
        }
        const question = String(request.body?.question || '').trim()
        const systemPrompt = [
          'You are YieldFlow, an educational fixed-income portfolio research assistant for an Indian investor.',
          'Analyze only the supplied portfolio facts. Do not invent market prices, RBI announcements, current FD rates, bond yields, tax rules, citations, or publication dates.',
          'No live web search or market-data feed is connected to this request. State clearly that current market trends could not be independently verified and distinguish general background knowledge from time-sensitive facts.',
          'Give a structured, practical review: portfolio concentration and diversification, maturity ladder and reinvestment timing, interest-rate sensitivity, liquidity/payout considerations, and tax/TDS points to verify.',
          'Identify missing information and state assumptions. Do not issue guaranteed-return claims or personalized buy/sell orders. Explain risks and suggest questions to discuss with a qualified financial professional.',
          'Never request or infer account numbers, holder identity, or other confidential details.',
        ].join(' ')

        const userPrompt = [
          question ? `Investor question: ${question}` : 'Review this fixed-income portfolio and identify useful considerations.',
          'Portfolio facts (INR):',
          JSON.stringify(portfolioContext),
          'Return readable Markdown. Begin with a short scope note about unavailable live market data.',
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
          message: timedOut
            ? 'AI research timed out. Please try again.'
            : 'AI research is temporarily unavailable.',
        })
      }
    },
  )
}
