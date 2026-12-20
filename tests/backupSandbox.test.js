import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import test from 'node:test'
import mongoose from 'mongoose'
import request from 'supertest'
import ExcelJS from 'exceljs'

process.env.NODE_ENV = 'production'
process.env.SERVER_DISABLE_START = 'true'
process.env.SERVER_MONGO_URI = 'mongodb://127.0.0.1:1/YieldFlowBackupSandbox'
process.env.SERVER_GOOGLE_CLIENT_ID = 'backup-sandbox.apps.example.test'
process.env.SERVER_SESSION_SECRET = 'backup-sandbox-session-secret-at-least-32-characters'
process.env.SERVER_ALLOWED_ORIGINS = 'https://backup-sandbox.example.test'
process.env.SERVER_SESSION_COOKIE_NAME = '__Host-yieldflow_session'
process.env.SERVER_BACKUP_MASTER_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

const { default: app, buildBackupWorkbookBuffer } = await import('../server/index.js')
const ownerUserId = '65f0000000000000000000a1'
const sessionToken = 'synthetic-backup-sandbox-session'
const sessionHash = createHmac('sha256', process.env.SERVER_SESSION_SECRET)
  .update(sessionToken)
  .digest('hex')
const BackupEncryptionKey = mongoose.model('BackupEncryptionKey')
const Deposit = mongoose.model('Deposit')
const SalarySaving = mongoose.model('SalarySaving')
const MasterData = mongoose.model('MasterData')
const Session = mongoose.model('YieldflowSession')
const User = mongoose.model('YieldflowUser')
const AuditLog = mongoose.model('YieldflowAuditLog')
const originals = {}
const store = {
  deposits: [],
  salarySavings: [],
  masterData: null,
  backupEncryptionKeys: new Map(),
}

const clone = (value) => structuredClone(value)
const chain = (load) => ({
  session() { return this },
  sort() { return this },
  lean: async () => clone(load()),
})
const authenticatedRequest = (method, path) => request(app)[method](path)
  .set('Cookie', `__Host-yieldflow_session=${encodeURIComponent(sessionToken)}`)
const route = (path) => `${path}?ownerUserId=${ownerUserId}`
const parseBinary = (response, callback) => {
  const chunks = []
  response.on('data', (chunk) => chunks.push(chunk))
  response.on('end', () => callback(null, Buffer.concat(chunks)))
}

const withOriginal = (target, key, replacement) => {
  originals[`${target.modelName || target.constructor?.name || 'object'}:${key}`] = {
    target,
    key,
    value: target[key],
  }
  target[key] = replacement
}

withOriginal(Session, 'findOne', () => chain(() => ({
  _id: 'sandbox-session-id',
  userId: ownerUserId,
  expiresAt: new Date(Date.now() + 60_000),
})))
withOriginal(Session, 'updateOne', async () => ({}))
withOriginal(User, 'findById', () => chain(() => ({
  _id: ownerUserId,
  displayName: 'Synthetic Sandbox Owner',
  email: 'sandbox@example.test',
  systemRole: 'user',
})))
withOriginal(User, 'find', () => chain(() => [{
  _id: ownerUserId,
  displayName: 'Synthetic Sandbox Owner',
  email: 'sandbox@example.test',
}]))
withOriginal(mongoose.model('PortfolioShare'), 'find', () => chain(() => []))
withOriginal(MasterData, 'distinct', async () => [ownerUserId])
withOriginal(Deposit, 'distinct', async () => [ownerUserId])
withOriginal(Deposit, 'find', (query = {}) => chain(() =>
  store.deposits.filter((deposit) =>
    (!query.ownerUserId || deposit.ownerUserId === query.ownerUserId) &&
    (!query.id?.$in || query.id.$in.includes(deposit.id)) &&
    (!query.id || query.id.$in?.includes(deposit.id)) &&
    (!query.isDeleted || deposit.isDeleted !== true),
)))
withOriginal(Deposit, 'deleteMany', async (query) => {
  store.deposits = store.deposits.filter((deposit) => deposit.ownerUserId !== query.ownerUserId)
})
withOriginal(Deposit, 'collection', Deposit.collection)
withOriginal(Deposit.collection, 'insertMany', async (rows) => {
  store.deposits.push(...clone(rows))
})
withOriginal(SalarySaving, 'find', (query = {}) => chain(() =>
  store.salarySavings.filter((saving) => !query.ownerUserId || saving.ownerUserId === query.ownerUserId),
))
withOriginal(SalarySaving, 'deleteMany', async (query) => {
  store.salarySavings = store.salarySavings.filter((saving) => saving.ownerUserId !== query.ownerUserId)
})
withOriginal(SalarySaving.collection, 'insertMany', async (rows) => {
  store.salarySavings.push(...clone(rows))
})
withOriginal(MasterData, 'findOne', () => chain(() => store.masterData))
withOriginal(BackupEncryptionKey, 'findOne', (query = {}) => chain(() =>
  store.backupEncryptionKeys.get(query.ownerUserId) || null,
))
withOriginal(BackupEncryptionKey, 'create', async (record) => {
  if (store.backupEncryptionKeys.has(record.ownerUserId)) {
    const error = new Error('duplicate backup key')
    error.code = 11000
    throw error
  }
  store.backupEncryptionKeys.set(record.ownerUserId, clone(record))
  return clone(record)
})
withOriginal(MasterData, 'findOneAndUpdate', async (_query, update) => {
  store.masterData = clone(update)
  return store.masterData
})
withOriginal(AuditLog, 'create', async () => [])
withOriginal(mongoose, 'startSession', async () => {
  let inTransaction = false
  let beforeTransaction
  return {
    async startTransaction() {
      beforeTransaction = clone(store)
      inTransaction = true
    },
    inTransaction() { return inTransaction },
    async abortTransaction() {
      Object.assign(store, beforeTransaction)
      inTransaction = false
    },
    async commitTransaction() { inTransaction = false },
    async endSession() {},
  }
})

const syntheticInvestment = () => ({
  id: 'sandbox-investment-1',
  ownerUserId,
  srNo: 1,
  bankName: 'Synthetic Bank',
  branchCity: 'Test Branch',
  holderName: 'Sandbox Owner',
  fundingSource: 'Sandbox Owner',
  instrumentType: 'FD',
  calculationFrequency: 'QUARTERLY',
  payoutMode: 'quarterly-fy',
  interestPayoutSchedule: 'prorated-boundaries-v1',
  interestPayoutOverrides: [{ key: 'first', grossAmount: 125, netAmount: 112.5 }],
  accountNumber: 'SYNTH-001',
  principalAmount: 10000,
  interestRate: 7.5,
  investmentDate: '2026-04-01',
  maturityDate: '2027-04-01',
  maturityBeforeTax: 10750,
  maturityAfterTax: 10675,
  totalInterestEarned: 750,
  tdsPercent: 10,
  tdsAmount: 75,
  interestPayoutBeforeTds: 300,
  interestPayoutAfterTds: 270,
  status: 'Open',
  isDeleted: false,
  allocations: [],
  cashSettlements: [],
  createdByUserId: ownerUserId,
  updatedByUserId: ownerUserId,
  createdAt: new Date('2026-04-01T10:00:00.000Z'),
  updatedAt: new Date('2026-04-02T10:00:00.000Z'),
})

const syntheticSalarySaving = () => ({
  id: 'sandbox-salary-1',
  ownerUserId,
  salaryMonth: '2026-04',
  amount: 15000,
  unavailable: [{ id: 'line-unavailable', amount: 1000, reason: 'Emergency fund' }],
  investmentAllocations: [{
    id: 'line-invested',
    investmentId: 'sandbox-investment-1',
    amount: 10000,
  }],
  notes: 'Synthetic sandbox record',
  createdByUserId: ownerUserId,
  updatedByUserId: ownerUserId,
  createdAt: new Date('2026-04-03T10:00:00.000Z'),
  updatedAt: new Date('2026-04-04T10:00:00.000Z'),
})

const buildCashBackup = (deposits) => buildBackupWorkbookBuffer({
  portfolioLabel: 'Synthetic Sandbox Owner',
  ownerUserId,
  deposits,
  masterData: {
    owners: [{
      id: 'sandbox-owner',
      name: 'Sandbox Owner',
      aliases: [],
      ownerType: 'Individual',
      isHuf: false,
      age: null,
      residentialStatus: '',
      taxSlabRate: 20,
    }],
    institutions: [{
      id: 'sandbox-bank',
      name: 'Synthetic Bank',
      branches: [{ id: 'sandbox-branch', name: 'Test Branch' }],
    }],
    instrumentTypes: [{ id: 'sandbox-fd', name: 'FD' }],
  },
  salarySavings: [],
})

test('sandbox exports, previews, replaces, and verifies a synthetic portfolio without MongoDB', async () => {
  store.deposits = [syntheticInvestment()]
  store.salarySavings = [syntheticSalarySaving()]
  store.masterData = {
    ownerUserId,
    owners: [{
      id: 'sandbox-owner',
      name: 'Sandbox Owner',
      aliases: [],
      ownerType: 'Individual',
      isHuf: false,
      age: null,
      residentialStatus: '',
      taxSlabRate: 20,
    }],
    institutions: [{
      id: 'sandbox-bank',
      name: 'Synthetic Bank',
      branches: [{ id: 'sandbox-branch', name: 'Test Branch' }],
    }],
    instrumentTypes: [{ id: 'sandbox-fd', name: 'FD' }],
  }

  const before = clone({
    deposits: store.deposits,
    salarySavings: store.salarySavings,
    masterData: store.masterData,
  })

  const exported = await authenticatedRequest('get', route('/api/data-backup/export'))
    .buffer(true)
    .parse(parseBinary)
    .expect(200)
  assert.ok(Buffer.isBuffer(exported.body), 'export endpoint should return an encrypted backup buffer')
  assert.match(exported.headers['content-type'], /yieldflow\\.encrypted-backup/)
  assert.equal(exported.body.subarray(0, 8).toString('ascii'), 'YFLOWBK1')
  assert.equal(store.backupEncryptionKeys.size, 1, 'export should create one encrypted per-user key record')

  const preview = await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', exported.body, 'synthetic-backup.yfb')
    .expect((response) => {
      assert.equal(response.status, 200, JSON.stringify(response.body))
    })
  assert.equal(preview.body.hasErrors, false, preview.body.errors.join('; '))
  assert.equal(preview.body.sourcePortfolioStatus, 'match')
  assert.equal(preview.body.summary.investmentCount, 1)
  assert.equal(preview.body.summary.salarySavingsCount, 1)
  assert.equal(preview.body.summary.preservedExistingSalarySavingsCount, 0)

  store.deposits = [{
    ...syntheticInvestment(),
    id: 'destination-only-investment',
    accountNumber: 'DESTINATION-ONLY',
  }]
  store.salarySavings = [{
    ...syntheticSalarySaving(),
    id: 'destination-only-salary',
    salaryMonth: '2026-05',
  }]
  store.masterData = {
    ownerUserId,
    owners: [],
    institutions: [],
    instrumentTypes: [],
  }

  const restored = await authenticatedRequest('post', route('/api/data-backup/restore'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .field('confirmSourceIdentity', 'true')
    .attach('file', exported.body, 'synthetic-backup.xlsx')
    .expect((response) => {
      assert.equal(response.status, 200, JSON.stringify(response.body))
    })

  assert.equal(restored.body.summary.investmentCount, 1)
  assert.equal(restored.body.summary.salarySavingsCount, 1)
  assert.deepEqual(store.deposits[0].interestPayoutOverrides, before.deposits[0].interestPayoutOverrides)
  assert.equal(store.deposits[0].createdAt.toISOString(), before.deposits[0].createdAt.toISOString())
  assert.deepEqual(store.salarySavings[0].investmentAllocations, before.salarySavings[0].investmentAllocations)
  assert.equal(store.salarySavings[0].createdAt.toISOString(), before.salarySavings[0].createdAt.toISOString())
  assert.deepEqual(store.masterData.owners, before.masterData.owners)
  assert.equal(store.deposits.some((deposit) => deposit.id === 'destination-only-investment'), false)
  assert.equal(store.salarySavings.some((saving) => saving.id === 'destination-only-salary'), false)
})

test('sandbox previews and restores valid cash allocations using the authenticated owner', async () => {
  const eventId = 'maturity:sandbox-cash-source'
  const source = {
    ...syntheticInvestment(),
    id: 'sandbox-cash-source',
    ownerUserId: 'untrusted-backup-owner',
    investmentDate: '2024-01-01',
    maturityDate: '2026-10-01',
    closureDate: '2026-10-01',
    status: 'Closed',
    maturityBeforeTax: 11000,
    maturityAfterTax: 10000,
    allocations: [],
    cashSettlements: [{ eventId, amount: 2000 }],
  }
  const destination = {
    ...syntheticInvestment(),
    id: 'sandbox-cash-destination',
    ownerUserId: 'untrusted-backup-owner',
    allocations: [{ eventId, amount: 8000 }],
    cashSettlements: [],
  }
  const workbookBuffer = await buildCashBackup([source, destination])

  const preview = await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', workbookBuffer, 'valid-cash-backup.xlsx')
    .expect(200)
  assert.equal(preview.body.hasErrors, false, preview.body.errors.join('; '))
  assert.equal(preview.body.errors.some((message) => message.includes('Cash-integrity')), false)

  await authenticatedRequest('post', route('/api/data-backup/restore'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .field('confirmSourceIdentity', 'true')
    .attach('file', workbookBuffer, 'valid-cash-backup.xlsx')
    .expect(200)

  assert.equal(store.deposits.every((deposit) => deposit.ownerUserId === ownerUserId), true)
  assert.deepEqual(
    store.deposits.find((deposit) => deposit.id === destination.id).allocations,
    destination.allocations,
  )
})

test('sandbox blocks over-capacity cash references during preview and restore', async () => {
  const eventId = 'maturity:sandbox-over-capacity-source'
  const source = {
    ...syntheticInvestment(),
    id: 'sandbox-over-capacity-source',
    investmentDate: '2024-01-01',
    maturityDate: '2026-10-01',
    closureDate: '2026-10-01',
    status: 'Closed',
    maturityBeforeTax: 11000,
    maturityAfterTax: 10000,
    allocations: [],
    cashSettlements: [{ eventId, amount: 6000 }],
  }
  const destination = {
    ...syntheticInvestment(),
    id: 'sandbox-over-capacity-destination',
    allocations: [{ eventId, amount: 5000 }],
    cashSettlements: [],
  }
  const workbookBuffer = await buildCashBackup([source, destination])
  const before = clone({
    deposits: store.deposits,
    salarySavings: store.salarySavings,
    masterData: store.masterData,
  })

  const preview = await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', workbookBuffer, 'over-capacity-cash-backup.xlsx')
    .expect(200)
  assert.equal(preview.body.hasErrors, true)
  assert.ok(preview.body.errors.some((message) =>
    message.includes('Cash-integrity error') && message.includes('over-consumed'),
  ))

  await authenticatedRequest('post', route('/api/data-backup/restore'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .field('confirmSourceIdentity', 'true')
    .attach('file', workbookBuffer, 'over-capacity-cash-backup.xlsx')
    .expect(400)

  assert.deepEqual(store.deposits, before.deposits)
  assert.deepEqual(store.salarySavings, before.salarySavings)
  assert.deepEqual(store.masterData, before.masterData)
})

test('sandbox rejects invalid backup uploads without changing portfolio data', async () => {
  const before = clone({
    deposits: store.deposits,
    salarySavings: store.salarySavings,
    masterData: store.masterData,
  })
  const malformedWorkbook = new ExcelJS.Workbook()
  malformedWorkbook.addWorksheet('Not a backup').addRow(['unexpected'])
  const malformedBuffer = Buffer.from(await malformedWorkbook.xlsx.writeBuffer())

  await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', malformedBuffer, 'malformed.xlsx')
    .expect(400)

  await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', Buffer.from('not an Excel workbook'), 'malformed.xlsx')
    .expect(400)

  await authenticatedRequest('post', route('/api/data-backup/restore'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', malformedBuffer, 'malformed.xlsx')
    .expect(400)

  await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', malformedBuffer, 'malformed.csv')
    .expect(400)

  assert.deepEqual(store.deposits, before.deposits)
  assert.deepEqual(store.salarySavings, before.salarySavings)
  assert.deepEqual(store.masterData, before.masterData)
})

test('sandbox imports and re-exports an attached backup workbook without MongoDB', {
  skip: !process.env.YIELDFLOW_SANDBOX_WORKBOOK,
}, async () => {
  const filePath = process.env.YIELDFLOW_SANDBOX_WORKBOOK
  const fileBuffer = await readFile(filePath)
  const fileName = basename(filePath)
  const preview = await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', fileBuffer, fileName)
    .expect((response) => {
      assert.equal(response.status, 200, 'attached backup should pass sandbox preview')
    })

  assert.equal(preview.body.hasErrors, false, 'attached backup should pass snapshot validation')

  const restored = await authenticatedRequest('post', route('/api/data-backup/restore'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .field('confirmSourceIdentity', 'true')
    .attach('file', fileBuffer, fileName)
    .expect((response) => {
      assert.equal(response.status, 200, 'attached backup should restore in the isolated sandbox')
    })

  const exported = await authenticatedRequest('get', route('/api/data-backup/export'))
    .buffer(true)
    .parse(parseBinary)
    .expect(200)
  assert.ok(Buffer.isBuffer(exported.body), 'sandbox export should return an XLSX buffer')

  const roundTrip = await authenticatedRequest('post', route('/api/data-backup/preview'))
    .set('Origin', 'https://backup-sandbox.example.test')
    .attach('file', exported.body, 'sandbox-round-trip.yfb')
    .expect((response) => {
      assert.equal(response.status, 200, 'exported backup should pass sandbox preview')
    })

  assert.equal(roundTrip.body.hasErrors, false, 'exported backup should remain restorable')
  assert.equal(roundTrip.body.summary.investmentCount, restored.body.summary.investmentCount)
  assert.equal(roundTrip.body.summary.salarySavingsCount, restored.body.summary.salarySavingsCount)
})

test('sandbox does not connect to MongoDB or keep test monkey patches installed', async () => {
  assert.equal(mongoose.connection.readyState, 0)

  Object.values(originals).forEach(({ target, key, value }) => {
    target[key] = value
  })
  Object.keys(originals).forEach((key) => delete originals[key])
})
