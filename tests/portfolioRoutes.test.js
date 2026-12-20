import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { registerPortfolioRoutes } from '../server/routes/portfolio.js'

test('portfolio route returns deposits canonicalized against the owner master data', async () => {
  const routes = {}
  const app = {
    get(path, ...handlers) { routes[path] = handlers.at(-1) },
  }
  const rawDeposit = { id: 'fd-1', bankName: 'Legacy Bank' }
  const masterData = { institutions: [{ name: 'Canonical Bank' }] }
  const dependencies = {
    Deposit: { find: (query) => ({
      lean: async () => {
        assert.deepEqual(query, { ownerUserId: 'portfolio-1' })
        return [rawDeposit]
      },
    }) },
    canonicalizeDepositAgainstMasterData: (deposit, masters) => ({
      ...deposit,
      bankName: masters.institutions[0].name,
    }),
    getMasterData: async (ownerUserId, options) => {
      assert.equal(ownerUserId, 'portfolio-1')
      assert.deepEqual(options, { createIfMissing: true })
      return masterData
    },
    normalizeDepositDoc: (deposit) => ({ ...deposit, normalized: true }),
    ownerScopedQuerySchema: z.object({}),
    requireAuth: () => {},
    resolvePortfolioContext: () => {},
    validateRequest: () => () => {},
  }
  registerPortfolioRoutes(app, dependencies)
  const response = { body: undefined, json(body) { this.body = body } }

  await routes['/api/deposits']({
    portfolioContext: { ownerUserId: 'portfolio-1', isOwner: true },
  }, response)

  assert.deepEqual(response.body, [{
    id: 'fd-1',
    bankName: 'Canonical Bank',
    normalized: true,
  }])
})
