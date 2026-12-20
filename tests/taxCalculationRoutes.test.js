import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { registerTaxCalculationRoutes } from '../server/routes/taxCalculation.js'

const ownerSummary = {
  ownerName: 'Mummy',
  totalEstimatedInterestAccrued: 1250,
  totalEstimatedInterestPaid: 800,
}

const createHarness = ({ owner, summary = ownerSummary } = {}) => {
  const routes = {}
  const observations = {}
  const app = {
    get(path, ...handlers) { routes[`GET ${path}`] = handlers.at(-1) },
    post(path, ...handlers) { routes[`POST ${path}`] = handlers.at(-1) },
  }
  const dependencies = {
    Deposit: { find: (query) => {
      observations.depositQuery = query
      return { lean: async () => [{ id: 'closed-investment', status: 'Closed' }] }
    } },
    buildTaxEstimationInvestmentInput: (deposit) => deposit,
    generateOwnerWiseFYTaxSummary: (investments) => {
      observations.investments = investments
      return { ownerWiseSummary: summary ? [summary] : [] }
    },
    getMasterData: async () => ({ owners: owner ? [owner] : [] }),
    normalizeDepositDoc: (deposit) => deposit,
    parseFinancialYearLabel: () => ({ label: '2026-27' }),
    requireAuth: () => {},
    resolvePortfolioContext: () => {},
    taxQuerySchema: z.object({}),
    validateRequest: () => () => {},
    writeRateLimiter: () => {},
    z,
  }
  registerTaxCalculationRoutes(app, dependencies)

  const invoke = async (overrides = {}) => {
    const response = {
      statusCode: 200,
      body: undefined,
      status(code) { this.statusCode = code; return this },
      json(body) { this.body = body; return this },
    }
    await routes['POST /api/tax-calculation']({
      query: { fy: '2026-27', ownerName: 'Mummy' },
      body: {
        accountingBasis: 'accrual',
        regime: 'both',
        income: {},
        deductions: {},
      },
      portfolioContext: { ownerUserId: 'portfolio-1', isOwner: true },
      ...overrides,
    }, response)
    return response
  }

  return { invoke, routes, observations }
}

const withFetch = async (implementation, run) => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = implementation
  try {
    await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}


test('tax-estimation route builds a summary from owner-scoped deposits and master data', async () => {
  const harness = createHarness({ owner: { name: 'Mummy' } })
  const response = {
    body: undefined,
    json(body) { this.body = body },
  }

  await harness.routes['GET /api/tax-estimation']({
    query: { fy: '2026-27' },
    portfolioContext: { ownerUserId: 'portfolio-1', isOwner: true },
  }, response)

  assert.deepEqual(response.body, { ownerWiseSummary: [ownerSummary] })
})


test('FY tax summary query excludes deleted investments but retains closed investments', async () => {
  const harness = createHarness({ owner: { name: 'Mummy' } })
  const response = { body: undefined, json(body) { this.body = body } }

  await harness.routes['GET /api/tax-estimation']({
    query: { fy: '2026-27' },
    portfolioContext: { ownerUserId: 'portfolio-1', isOwner: true },
  }, response)

  assert.deepEqual(harness.observations.depositQuery, {
    ownerUserId: 'portfolio-1',
    isDeleted: { $ne: true },
  })
  assert.equal(harness.observations.investments[0].status, 'Closed')
})

test('tax calculation rejects an owner with an incomplete master profile', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: false, age: null, residentialStatus: 'resident' },
  })
  const response = await invoke()

  assert.equal(response.statusCode, 422)
  assert.equal(response.body.code, 'TAX_PROFILE_INCOMPLETE')
  assert.equal(response.body.interestSummary, ownerSummary)
})

test('tax calculation rejects HUF with an explicit provider capability message', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: true, age: null, residentialStatus: 'resident' },
  })
  const response = await invoke()

  assert.equal(response.statusCode, 422)
  assert.equal(response.body.code, 'UNSUPPORTED_HUF_TAX_CALCULATION')
  assert.match(response.body.message, /HUF profile is saved/)
})

test('tax calculation rejects RNOR and Non-Resident profiles separately from HUF', async (t) => {
  for (const residentialStatus of ['rnor', 'non-resident']) {
    await t.test(residentialStatus, async () => {
      const { invoke } = createHarness({
        owner: { name: 'Mummy', isHuf: false, age: 66, residentialStatus },
      })
      const response = await invoke()

      assert.equal(response.statusCode, 422)
      assert.equal(response.body.code, 'UNSUPPORTED_RESIDENTIAL_STATUS')
      assert.match(response.body.message, /Resident Individuals only/)
    })
  }
})

test('tax calculation reports when no selected-owner FY interest summary exists', async () => {
  const { invoke } = createHarness({ owner: null, summary: null })
  const response = await invoke()

  assert.equal(response.statusCode, 404)
  assert.equal(response.body.code, 'OWNER_TAX_DATA_NOT_FOUND')
})

test('tax calculation sends saved age and accrual interest, not owner identifiers, to provider', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', aliases: ['Mom'], isHuf: false, age: 66, residentialStatus: 'resident' },
  })
  const calls = []

  await withFetch(async (url, options = {}) => {
    calls.push({ url: String(url), options })
    if (String(url).endsWith('/version')) {
      return { ok: true, json: async () => ({ rules: [{ fy: '2026-27', verified: true }] }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        engine: 'test-engine',
        terms: [],
        result: { fy: '2026-27', verified: true, rulesVersion: 'test-rules' },
      }),
    }
  }, async () => {
    const response = await invoke({
      body: { accountingBasis: 'accrual', regime: 'both', income: {}, deductions: {} },
    })

    assert.equal(response.statusCode, 200)
    assert.equal(response.body.taxableInterestUsed, 1250)
    assert.equal(response.body.provider.verified, true)
    assert.equal(calls.length, 2)
    const sentPayload = JSON.parse(calls[1].options.body)
    assert.equal(sentPayload.age, 66)
    assert.equal(sentPayload.income.depositInterest, 1250)
    assert.equal(Object.hasOwn(sentPayload, 'ownerName'), false)
    assert.equal(Object.hasOwn(sentPayload, 'residentialStatus'), false)
  })
})

test('tax calculation uses paid interest for cash basis', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' },
  })

  await withFetch(async (url) => String(url).endsWith('/version')
    ? { ok: true, json: async () => ({ rules: [] }) }
    : {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, result: { fy: '2026-27' } }),
      }, async () => {
    const response = await invoke({
      body: { accountingBasis: 'cash', regime: 'new', income: {}, deductions: {} },
    })
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.taxableInterestUsed, 800)
    assert.equal(response.body.accountingBasis, 'cash')
  })
})

test('tax calculation converts provider version timeout into a 504 response', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' },
  })

  await withFetch(async () => {
    const error = new Error('request timed out')
    error.name = 'TimeoutError'
    throw error
  }, async () => {
    const response = await invoke()
    assert.equal(response.statusCode, 504)
    assert.equal(response.body.code, 'TAX_API_TIMEOUT')
    assert.equal(response.body.taxableInterestUsed, 1250)
  })
})

test('tax calculation converts provider connection failures into a 502 response', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' },
  })

  await withFetch(async () => { throw new TypeError('connection refused') }, async () => {
    const response = await invoke()
    assert.equal(response.statusCode, 502)
    assert.equal(response.body.code, 'TAX_API_UNAVAILABLE')
  })
})

test('tax calculation converts calculation endpoint timeout into a 504 response', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' },
  })
  let calls = 0

  await withFetch(async (url) => {
    calls += 1
    if (String(url).endsWith('/version')) {
      return { ok: true, json: async () => ({ rules: [] }) }
    }
    const error = new Error('calculation timed out')
    error.name = 'TimeoutError'
    throw error
  }, async () => {
    const response = await invoke()
    assert.equal(calls, 2)
    assert.equal(response.statusCode, 504)
    assert.equal(response.body.code, 'TAX_API_TIMEOUT')
  })
})

test('tax calculation preserves the provider rate-limit response code', async () => {
  const { invoke } = createHarness({
    owner: { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' },
  })
  await withFetch(async (url) => String(url).endsWith('/version')
    ? { ok: true, json: async () => ({ rules: [] }) }
    : { ok: false, status: 429, json: async () => ({ error: 'Rate limit reached' }) }, async () => {
    const response = await invoke()
    assert.equal(response.statusCode, 429)
    assert.equal(response.body.code, 'TAX_API_RATE_LIMITED')
    assert.equal(response.body.message, 'Rate limit reached')
  })
})

test('tax calculation handles non-success provider version and calculation responses', async (t) => {
  const owner = { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' }
  await t.test('version endpoint returns an error', async () => {
    const { invoke } = createHarness({ owner })
    await withFetch(async () => ({ ok: false }), async () => {
      const response = await invoke()
      assert.equal(response.statusCode, 502)
      assert.equal(response.body.code, 'TAX_API_VERSION_UNAVAILABLE')
    })
  })
  await t.test('calculation endpoint returns an error payload', async () => {
    const { invoke } = createHarness({ owner })
    let calls = 0
    await withFetch(async (url) => {
      calls += 1
      return String(url).endsWith('/version')
        ? { ok: true, json: async () => ({ rules: [] }) }
        : { ok: false, status: 400, json: async () => ({ error: 'Invalid provider request' }) }
    }, async () => {
      const response = await invoke()
      assert.equal(calls, 2)
      assert.equal(response.statusCode, 502)
      assert.equal(response.body.code, 'TAX_API_CALCULATION_FAILED')
      assert.equal(response.body.message, 'Invalid provider request')
    })
  })
})

test('tax calculation maps malformed successful version responses to 502', async (t) => {
  const owner = { name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' }

  await t.test('invalid JSON', async () => {
    const { invoke } = createHarness({ owner })
    await withFetch(async () => ({
      ok: true,
      json: async () => { throw new SyntaxError('invalid JSON') },
    }), async () => {
      const response = await invoke()
      assert.equal(response.statusCode, 502)
      assert.equal(response.body.code, 'TAX_API_VERSION_UNAVAILABLE')
    })
  })

  await t.test('rules is not an array', async () => {
    const { invoke } = createHarness({ owner })
    await withFetch(async () => ({
      ok: true,
      json: async () => ({ rules: { fy: '2026-27' } }),
    }), async () => {
      const response = await invoke()
      assert.equal(response.statusCode, 502)
      assert.equal(response.body.code, 'TAX_API_VERSION_UNAVAILABLE')
    })
  })
})
