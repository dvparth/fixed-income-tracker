import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { emptyMasterData, normalizeMasterData } from '../shared/masterData.js'
import { registerMasterDataRoutes } from '../server/routes/masterData.js'

const createHarness = ({ referenceViolations = [], previousMaster = null } = {}) => {
  const routes = {}
  const auditEntries = []
  let savedDocument = null
  let writeCount = 0
  let propagatedEffects = null
  let reconciledMaster = null
  const app = {
    get(path, ...handlers) { routes[`GET ${path}`] = handlers.at(-1) },
    put(path, ...handlers) { routes[`PUT ${path}`] = handlers.at(-1) },
  }
  const dependencies = {
    Deposit: { find: () => ({ lean: async () => [] }) },
    MasterData: {
      findOne: () => ({ lean: async () => previousMaster }),
      findOneAndUpdate: (_query, update) => {
        writeCount += 1
        savedDocument = { _id: 'master-record-1', ...update }
        // Mongoose findOneAndUpdate returns a query; the route chains .lean().
        return { lean: async () => savedDocument }
      },
    },
    buildBranchRenameEffects: () => [],
    buildMasterRenameMap: (previousItems, nextItems) =>
      previousItems[0]?.name === 'Old Owner' && nextItems[0]?.name === 'New Owner'
        ? { 'Old Owner': 'New Owner' }
        : {},
    emptyMasterData,
    findMasterReferenceViolations: () => referenceViolations,
    getMasterData: async () => ({ owners: [{ name: 'Saved Owner' }], institutions: [], instrumentTypes: [] }),
    masterDataBodySchema: z.object({}).passthrough(),
    normalizeMasterData,
    ownerScopedQuerySchema: z.object({}),
    propagateMasterRenames: async (_ownerUserId, effects) => {
      propagatedEffects = effects
      return 2
    },
    reconcileDepositsWithMasterData: async (_ownerUserId, master) => {
      reconciledMaster = master
      return 3
    },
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

  return {
    routes, request, response, auditEntries,
    get savedDocument() { return savedDocument },
    get writeCount() { return writeCount },
    get propagatedEffects() { return propagatedEffects },
    get reconciledMaster() { return reconciledMaster },
  }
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

test('master-data PUT propagates renames, reconciles investments, and audits updates', async () => {
  const previousMaster = {
    owners: [{ id: 'owner-old', name: 'Old Owner' }],
    institutions: [],
    instrumentTypes: [],
  }
  const harness = createHarness({ previousMaster })
  const res = harness.response()

  await harness.routes['PUT /api/master-data'](harness.request({
    owners: [{ id: 'owner-new', name: 'New Owner', isHuf: false, age: 40, residentialStatus: 'resident' }],
    institutions: [],
    instrumentTypes: [],
  }), res)

  assert.equal(res.statusCode, 200)
  assert.deepEqual(harness.propagatedEffects.ownerRenameMap, {
    'Old Owner': 'New Owner',
  })
  assert.equal(harness.reconciledMaster.owners[0].name, 'New Owner')
  assert.equal(res.body.renameEffects.renamedDepositCount, 2)
  assert.equal(res.body.renameEffects.reconciledDepositCount, 3)
  assert.equal(harness.auditEntries[0].action, 'admin.masterData.update')
  assert.deepEqual(harness.auditEntries[0].metadata.ownerRenameMap, {
    'Old Owner': 'New Owner',
  })
})
