import assert from 'node:assert/strict'
import test from 'node:test'
import { registerInvestmentRoutes } from '../server/routes/investments.js'
import { registerInvestmentImportRoutes } from '../server/routes/investmentImport.js'

const ownerUserId = 'owner-1'
const sessionUser = { id: 'actor-1', systemRole: 'user' }

const makeQuery = (resolver) => ({
  session() { return this },
  lean: async () => resolver(),
})

const invokeRoute = async (handler, request) => {
  const response = {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
  await handler(request, response)
  return response
}

const investmentDependencies = ({ mongoose, Deposit, SalarySaving, lockPortfolioForMutation, getArchiveDependents = () => [] }) => ({
  Deposit,
  SalarySaving,
  backupRestoreRateLimiter: () => {},
  buildUpdateQuery: (id, owner) => ({ id, ownerUserId: owner }),
  crypto: { randomUUID: () => 'generated-link-id' },
  depositCreateBodySchema: {},
  depositCompleteUpdateBodySchema: {},
  depositUpdateBodySchema: {},
  mergeDepositUpdate: (existing, update) => ({ ...existing, ...update }),
  getArchiveDependents,
  idParamSchema: {},
  investmentRenewalBodySchema: {},
  lockPortfolioForMutation,
  mongoose,
  normalizeDepositDoc: (value) => value,
  ownerScopedQuerySchema: {},
  removeFundingLinksForDeletedDeposit: async () => [],
  requireAdmin: () => {},
  requireAuth: () => {},
  requirePortfolioWriteAccess: () => {},
  resolvePortfolioContext: () => {},
  sanitizeDepositWritePayload: (value) => ({ ...value }),
  sanitizeDepositUpdatePayload: (value) => ({ ...value }),
  validateRequest: () => () => {},
  validatePortfolioCashIntegrity: () => ({ valid: true, issues: [] }),
  writeAdminAuditLog: async () => {},
  writeRateLimiter: () => {},
})

const capturePostRoutes = (register) => {
  const routes = new Map()
  const app = {
    post(path, ...handlers) { routes.set(path, handlers.at(-1)) },
    put() {},
    delete() {},
  }
  register(app)
  return routes
}

test('renewal revalidates salary links after acquiring the portfolio mutation lock', async () => {
  const parent = {
    id: 'parent-1',
    ownerUserId,
    status: 'Open',
    principalAmount: 1000,
    investmentDate: '2026-01-01',
    maturityDate: '2027-01-01',
  }
  const saving = {
    id: 'salary-1',
    ownerUserId,
    salaryMonth: '2026-04',
    amount: 1000,
    unavailable: [],
    investmentAllocations: [{ id: 'parent-link', investmentId: parent.id, amount: 500 }],
  }
  const mongoose = {
    connection: { readyState: 1 },
    startSession: async () => ({
      withTransaction: async (callback) => callback(),
      endSession: async () => {},
    }),
  }
  let lockAcquired = false
  let writes = 0
  const Deposit = {
    findOne: () => makeQuery(() => parent),
    find: () => makeQuery(() => [parent]),
    findOneAndUpdate: () => { writes += 1; return makeQuery(() => parent) },
    create: async () => { writes += 1; return [{ toObject: () => ({ id: 'successor-1' }) }] },
  }
  const SalarySaving = {
    find: () => makeQuery(() => [saving]),
    findOneAndUpdate: () => { writes += 1; return makeQuery(() => saving) },
  }
  const lockPortfolioForMutation = async () => {
    lockAcquired = true
    // Simulate another salary edit committing before this renewal gets the lock.
    saving.investmentAllocations[0].amount = 100
  }
  const routes = capturePostRoutes((app) => registerInvestmentRoutes(
    app,
    investmentDependencies({ mongoose, Deposit, SalarySaving, lockPortfolioForMutation }),
  ))
  const handler = routes.get('/api/deposits/:id/renew')
  const response = await invokeRoute(handler, {
    params: { id: parent.id },
    query: {},
    body: {
      closedInvestment: {
        id: parent.id,
        status: 'Closed',
        principalAmount: 1000,
        investmentDate: '2026-01-01',
        maturityDate: '2027-01-01',
      },
      successorInvestment: {
        id: 'successor-1',
        status: 'Open',
        principalAmount: 500,
        investmentDate: '2027-01-01',
        maturityDate: '2028-01-01',
      },
      salaryAllocations: [{ salarySavingId: saving.id, amount: 300 }],
    },
    portfolioContext: { ownerUserId },
    sessionUser,
    requestId: 'request-1',
  })

  assert.equal(lockAcquired, true)
  assert.equal(response.statusCode, 400)
  assert.match(response.body.message, /cannot exceed its amount linked to the parent/)
  assert.equal(writes, 0, 'invalid stale allocations must not write the parent, successor, or salary record')
})

test('archive rechecks salary dependencies after acquiring the portfolio mutation lock', async () => {
  const parent = { id: 'investment-archive', ownerUserId, status: 'Open', isDeleted: false }
  const salaryRecords = []
  const mongoose = {
    connection: { readyState: 1 },
    startSession: async () => ({
      withTransaction: async (callback) => callback(),
      endSession: async () => {},
    }),
  }
  let writes = 0
  const Deposit = {
    findOne: () => makeQuery(() => parent),
    find: () => makeQuery(() => [parent]),
    findOneAndUpdate: () => { writes += 1; return makeQuery(() => ({ ...parent, isDeleted: true })) },
  }
  const SalarySaving = {
    find: () => makeQuery(() => salaryRecords),
  }
  const lockPortfolioForMutation = async () => {
    salaryRecords.push({
      id: 'salary-created-under-lock',
      ownerUserId,
      investmentAllocations: [{ investmentId: parent.id, amount: 100 }],
    })
  }
  const routes = capturePostRoutes((app) => registerInvestmentRoutes(
    app,
    investmentDependencies({
      mongoose,
      Deposit,
      SalarySaving,
      lockPortfolioForMutation,
    }),
  ))
  const response = await invokeRoute(routes.get('/api/deposits/:id/archive'), {
    params: { id: parent.id },
    query: {},
    body: {},
    portfolioContext: { ownerUserId },
    sessionUser,
    requestId: 'request-2',
  })

  assert.equal(response.statusCode, 409)
  assert.match(response.body.message, /linked to salary savings/)
  assert.equal(writes, 0, 'an investment with a newly-created salary dependency must not be archived')
})

test('archive rechecks active child cash dependencies after acquiring the mutation lock', async () => {
  const parent = { id: 'funding-source', ownerUserId, status: 'Closed', isDeleted: false }
  const deposits = [parent]
  const mongoose = {
    connection: { readyState: 1 },
    startSession: async () => ({
      withTransaction: async (callback) => callback(),
      endSession: async () => {},
    }),
  }
  let writes = 0
  const Deposit = {
    findOne: () => makeQuery(() => parent),
    find: () => makeQuery(() => deposits),
    findOneAndUpdate: () => { writes += 1; return makeQuery(() => ({ ...parent, isDeleted: true })) },
  }
  const SalarySaving = {
    find: () => makeQuery(() => []),
  }
  const lockPortfolioForMutation = async () => {
    deposits.push({
      id: 'active-child',
      ownerUserId,
      parentInvestmentId: parent.id,
      allocations: [{ eventId: 'maturity:funding-source', amount: 100 }],
    })
  }
  const routes = capturePostRoutes((app) => registerInvestmentRoutes(
    app,
    investmentDependencies({
      mongoose,
      Deposit,
      SalarySaving,
      lockPortfolioForMutation,
      getArchiveDependents: (_parent, ownerDeposits) =>
        ownerDeposits.filter((investment) => investment.id === 'active-child'),
    }),
  ))
  const response = await invokeRoute(routes.get('/api/deposits/:id/archive'), {
    params: { id: parent.id },
    query: {},
    body: {},
    portfolioContext: { ownerUserId },
    sessionUser,
    requestId: 'request-archive-child',
  })

  assert.equal(response.statusCode, 409)
  assert.deepEqual(response.body.dependents.map((item) => item.id), ['active-child'])
  assert.equal(writes, 0, 'an investment with a newly-created child dependency must not be archived')
})

test('confirmed import repeats duplicate-identity validation inside the mutation lock', async () => {
  const deposits = []
  const mongoose = {
    startSession: async () => ({
      withTransaction: async (callback) => callback(),
      endSession: async () => {},
    }),
  }
  let createCalls = 0
  const Deposit = {
    find: () => makeQuery(() => deposits),
    create: async () => { createCalls += 1; return [] },
  }
  const MasterData = {
    findOneAndUpdate: () => makeQuery(() => ({})),
  }
  const row = { accountNumber: 'ACC-1' }
  const validateAndNormalizeImportRows = ({ rows, existingDeposits }) => {
    const duplicate = existingDeposits.some((deposit) => deposit.accountNumber === 'ACC-1')
    const normalized = { id: 'new-investment', accountNumber: 'ACC-1' }
    return {
      errors: [],
      rows: [{ rowNumber: 2, errors: duplicate ? ['Duplicate investment identity.'] : [], normalized }],
      validRows: duplicate ? [] : [normalized],
    }
  }
  const routes = new Map()
  const app = {
    post(path, ...handlers) { routes.set(path, handlers.at(-1)) },
    put() {},
    delete() {},
  }
  registerInvestmentImportRoutes(app, {
    Deposit,
    MasterData,
    buildImportMasterChanges: () => ({}),
    crypto: { randomBytes: () => Buffer.from('abc') },
    getMasterData: async () => ({ owners: [], institutions: [], instrumentTypes: [] }),
    importQuerySchema: {},
    importRateLimiter: () => {},
    importUpload: { single: () => () => {} },
    lockPortfolioForMutation: async () => {
      // A competing import wins the race before this confirmed import locks.
      deposits.push({ id: 'already-imported', accountNumber: 'ACC-1' })
    },
    mergeMasterDataForImport: (masterData) => masterData,
    mongoose,
    normalizeDepositDoc: (value) => value,
    parseImportWorkbook: async () => ({ rows: [row] }),
    requireAuth: () => {},
    requirePortfolioWriteAccess: () => {},
    resolvePortfolioContext: () => {},
    validateAndNormalizeImportRows,
    validateRequest: () => () => {},
    writeAdminAuditLog: async () => {},
  })

  const response = await invokeRoute(routes.get('/api/investment-import'), {
    file: {
      buffer: Buffer.from('xlsx'),
      originalname: 'investments.xlsx',
    },
    query: { dryRun: 'false' },
    portfolioContext: { ownerUserId, isOwner: true },
    sessionUser,
    requestId: 'request-3',
  })

  assert.equal(response.statusCode, 422)
  assert.match(response.body.rowErrors[0].messages[0], /Duplicate/)
  assert.equal(createCalls, 0, 'the duplicate import must be rejected before insertion')
})


test('confirmed import merges against master data re-read inside the owner transaction', async () => {
  const mongoose = {
    startSession: async () => ({
      withTransaction: async (callback) => callback(),
      endSession: async () => {},
    }),
  }
  const initialMasterData = { owners: [], institutions: [], instrumentTypes: [] }
  const latestMasterData = {
    owners: [{ id: 'owner-concurrent', name: 'Concurrent Owner' }],
    institutions: [{ id: 'bank-concurrent', name: 'Concurrent Bank', branches: [] }],
    instrumentTypes: [],
  }
  let masterReadCount = 0
  let transactionMasterReadUsedSession = false
  let persistedMasterData
  let importedDocuments = []
  const row = { accountNumber: 'ACC-2' }
  const routes = new Map()
  const app = {
    post(path, ...handlers) { routes.set(path, handlers.at(-1)) },
    put() {},
    delete() {},
  }

  registerInvestmentImportRoutes(app, {
    Deposit: {
      find: () => makeQuery(() => []),
      create: async (documents) => {
        importedDocuments = documents
        return documents
      },
    },
    MasterData: {
      findOneAndUpdate: (_query, update) => {
        persistedMasterData = update
        return makeQuery(() => update)
      },
    },
    buildImportMasterChanges: () => ({
      owners: [],
      institutions: ['New Imported Bank'],
      instrumentTypes: [],
      branches: [],
    }),
    crypto: { randomBytes: () => Buffer.from('abc') },
    getMasterData: async (_owner, options = {}) => {
      masterReadCount += 1
      if (masterReadCount === 1) return initialMasterData
      transactionMasterReadUsedSession = Boolean(options.session)
      return latestMasterData
    },
    importQuerySchema: {},
    importRateLimiter: () => {},
    importUpload: { single: () => () => {} },
    lockPortfolioForMutation: async () => {},
    mergeMasterDataForImport: (masterData, additions) => ({
      ...masterData,
      institutions: [
        ...(masterData.institutions || []),
        ...(additions.institutions || []).map((name) => ({ id: name, name, branches: [] })),
      ],
    }),
    mongoose,
    normalizeDepositDoc: (value) => value,
    parseImportWorkbook: async () => ({ rows: [row] }),
    requireAuth: () => {},
    requirePortfolioWriteAccess: () => {},
    resolvePortfolioContext: () => {},
    validateAndNormalizeImportRows: ({ rows }) => ({
      errors: [],
      rows: rows.map((source) => ({
        rowNumber: 2,
        errors: [],
        normalized: {
          ...source,
          id: 'imported-2',
          accountNumber: 'ACC-2',
          bankName: 'New Imported Bank',
        },
      })),
      validRows: [{
        id: 'imported-2',
        accountNumber: 'ACC-2',
        bankName: 'New Imported Bank',
      }],
    }),
    validateRequest: () => () => {},
    writeAdminAuditLog: async () => {},
  })

  const response = await invokeRoute(routes.get('/api/investment-import'), {
    file: { buffer: Buffer.from('xlsx'), originalname: 'investments.xlsx' },
    query: { dryRun: 'false' },
    portfolioContext: { ownerUserId, isOwner: true },
    sessionUser,
    requestId: 'request-import-master-race',
  })

  assert.equal(response.statusCode, 200)
  assert.equal(masterReadCount, 2, 'the route should read master data for preflight and again inside the transaction')
  assert.equal(transactionMasterReadUsedSession, true)
  assert.deepEqual(
    persistedMasterData.institutions.map((institution) => institution.name),
    ['Concurrent Bank', 'New Imported Bank'],
    'a concurrent master-data addition must be preserved when the import commits',
  )
  assert.equal(importedDocuments.length, 1)
})
