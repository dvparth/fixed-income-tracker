import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { emptyMasterData, normalizeMasterData } from '../shared/masterData.js'
import { registerMasterDataRoutes } from '../server/routes/masterData.js'

const createHarness = ({ referenceViolations = [] } = {}) => {
  const routes = {}
  const auditEntries = []
  let savedDocument = null
  let writeCount = 0
  const app = {
    get(path, ...handlers) { routes[`GET ${path}`] = handlers.at(-1) },
    put(path, ...handlers) { routes[`PUT ${path}`] = handlers.at(-1) },
  }
  const dependencies = {
    Deposit: { find: () => ({ lean: async () => [] }) },
    MasterData: {
      findOne: () => ({ lean: async () => null }),
      findOneAndUpdate: async (_query, update) => {
        writeCount += 1
        savedDocument = { _id: 'master-record-1', ...update }
        return savedDocument
      },
    },
    buildBranchRenameEffects: () => [],
    buildMasterRenameMap: () => ({}),
    emptyMasterData,
    findMasterReferenceViolations: () => referenceViolations,
    getMasterData: async () => ({ owners: [{ name: 'Saved Owner' }], institutions: [], instrumentTypes: [] }),
    masterDataBodySchema: z.object({}).passthrough(),
    normalizeMasterData,
    ownerScopedQuerySchema: z.object({}),
    propagateMasterRenames: async () => 0,
    reconcileDepositsWithMasterData: async () => 0,
    requireAuth: () => {},
    requirePortfolioWriteAccess: () => {},
    resolvePortfolioContext: () => {},
    validateRequest: () => () => {},
    writeAdminAuditLog: async (entry) => auditEntries.push(entry),
    writeRateLimiter: () => {},
  }
  registerMasterDataRoutes(app, dependencies)

  const request = (body = {}) => ({
    body,
    query: { ownerUserId: 'portfolio-1' },
    portfolioContext: { ownerUserId: 'portfolio-1', isOwner: true },
    sessionUser: { id: 'user-1' },
  })
  const response = () => ({
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  })

  return { routes, request, response, auditEntries, get savedDocument() { return savedDocument }, get writeCount() { return writeCount } }
}

test('master-data GET returns the owner-scoped master record', async () => {
  const harness = createHarness()
  const res = harness.response()

  await harness.routes['GET /api/master-data'](harness.request(), res)

  assert.equal(res.statusCode, 200)
  assert.equal(res.body.owners[0].name, 'Saved Owner')
})

test('master-data PUT persists normalized HUF and Individual tax profiles', async () => {
  const harness = createHarness()
  const res = harness.response()
  const body = {
    owners: [
      { id: 'huf-1', name: 'Family HUF', isHuf: true, age: 55, residentialStatus: 'rnor' },
      { id: 'person-1', name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident' },
    ],
    institutions: [],
    instrumentTypes: [],
  }

  await harness.routes['PUT /api/master-data'](harness.request(body), res)

  assert.equal(res.statusCode, 200)
  assert.equal(harness.writeCount, 1)
  assert.equal(res.body.owners.find((owner) => owner.id === 'huf-1').age, null)
  assert.equal(res.body.owners.find((owner) => owner.id === 'huf-1').residentialStatus, 'rnor')
  assert.equal(res.body.owners.find((owner) => owner.id === 'person-1').age, 66)
  assert.equal(res.body.owners.find((owner) => owner.id === 'person-1').residentialStatus, 'resident')
  assert.equal(harness.auditEntries.length, 1)
  assert.equal(harness.auditEntries[0].action, 'admin.masterData.create')
})

test('master-data PUT refuses to remove master entries referenced by investments', async () => {
  const harness = createHarness({ referenceViolations: ['Owner is still referenced by an investment.'] })
  const res = harness.response()

  await harness.routes['PUT /api/master-data'](harness.request({
    owners: [],
    institutions: [],
    instrumentTypes: [],
  }), res)

  assert.equal(res.statusCode, 400)
  assert.match(res.body.error, /Cannot delete referenced master data/)
  assert.equal(harness.writeCount, 0)
  assert.equal(harness.auditEntries.length, 0)
})
