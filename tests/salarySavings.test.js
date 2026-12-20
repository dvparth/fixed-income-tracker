import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { PassThrough, Readable } from 'node:stream'
import test from 'node:test'
import mongoose from 'mongoose'
import request from 'supertest'
import ExcelJS from 'exceljs'
import { createWorkbookServices } from '../server/services/workbooks.js'
import {
  createRenewedInvestmentAllocation,
  deriveMaturitySalaryAllocations,
  filterSavingsByFinancialYear,
  splitInvestmentAllocations,
  summarizeInvestmentSalaryFunding,
  summarizeSavings,
} from '../src/features/salary/salarySavingsModel.js'

process.env.NODE_ENV = 'production'
process.env.SERVER_DISABLE_START = 'true'
process.env.SERVER_MONGO_URI = process.env.SERVER_MONGO_URI || 'mongodb://localhost:27017/YieldFlowTest'
process.env.SERVER_GOOGLE_CLIENT_ID =
  process.env.SERVER_GOOGLE_CLIENT_ID || 'test-client.apps.googleusercontent.com'
process.env.SERVER_SESSION_SECRET = 'salary-test-session-secret-at-least-32-characters'
process.env.SERVER_ALLOWED_ORIGINS = 'https://app.example.test'
process.env.SERVER_SESSION_COOKIE_NAME = '__Host-yieldflow_session'
process.env.SERVER_ADMIN_EMAILS = 'owner@example.test'

const {
  default: app,
  buildBackupWorkbookBuffer,
  normalizeImportDate,
  parseBackupWorkbook,
  parseImportWorkbook,
  validateBackupSnapshot,
  validateAndNormalizeImportRows,
  resolveCashSourceEvent,
  validatePortfolioCashIntegrity,
} = await import('../server/index.js')
const ownerUserId = '65f000000000000000000001'
const sessionToken = 'salary-savings-test-session'
const sessionHash = createHmac('sha256', process.env.SERVER_SESSION_SECRET).update(sessionToken).digest('hex')
const SalarySaving = mongoose.model('SalarySaving')
const Deposit = mongoose.model('Deposit')
const YieldflowAuditLog = mongoose.model('YieldflowAuditLog')
let currentUserRole = 'user'
const testInvestments = [
  { id: 'investment-1', bankName: 'Test Bank', accountNumber: 'A-1', principalAmount: 1000 },
  { id: 'investment-2', bankName: 'Other Bank', accountNumber: 'B-1', principalAmount: 1000 },
]
const storedSalarySavings = []
const authenticatedRequest = (method, path) => request(app)[method](path)
  .set('Cookie', `__Host-yieldflow_session=${encodeURIComponent(sessionToken)}`)

test('audit operation keys are omitted unless a non-empty key is supplied', () => {
  const baseAudit = {
    actorUserId: ownerUserId,
    actorEmail: 'audit@example.test',
    actorRole: 'admin',
    action: 'admin.investment.update',
    targetType: 'investment',
  }

  const auditWithoutKey = new YieldflowAuditLog(baseAudit).toObject()
  assert.equal(Object.hasOwn(auditWithoutKey, 'operationKey'), false)

  const auditWithKey = new YieldflowAuditLog({
    ...baseAudit,
    operationKey: '  investment:cleanup:source:target  ',
  }).toObject()
  assert.equal(auditWithKey.operationKey, 'investment:cleanup:source:target')

  const operationIndex = YieldflowAuditLog.schema.indexes().find(
    ([fields, options]) => fields.operationKey === 1 && options.name === 'unique_audit_operation',
  )
  assert.equal(operationIndex?.[1].unique, true)
  assert.equal(operationIndex?.[1].sparse, true)
})

mongoose.model('YieldflowSession').findOne = () => ({
  lean: async () => ({ _id: 'session-id', userId: ownerUserId, expiresAt: new Date(Date.now() + 60_000) }),
})
mongoose.model('YieldflowSession').updateOne = async () => ({})
mongoose.model('YieldflowUser').findById = () => ({
  lean: async () => ({ _id: ownerUserId, displayName: 'Test Owner', email: 'owner@example.test', systemRole: currentUserRole }),
})
mongoose.model('YieldflowUser').find = () => ({
  lean: async () => [{ _id: ownerUserId, displayName: 'Test Owner', email: 'owner@example.test' }],
})
mongoose.model('PortfolioShare').find = () => ({ lean: async () => [] })
mongoose.model('MasterData').distinct = async () => [ownerUserId]
Deposit.distinct = async () => [ownerUserId]
Deposit.find = (query = {}) => ({
  lean: async () => testInvestments.filter((investment) =>
    !query.id?.$in || query.id.$in.includes(investment.id),
  ),
})
Deposit.findOne = () => ({
  lean: async () => ({
    id: 'investment-1',
    ownerUserId,
    bankName: 'Test Bank',
    accountNumber: 'A-1',
    principalAmount: 1000,
    status: 'Open',
    isDeleted: false,
  }),
})
SalarySaving.find = (query = {}) => ({
  sort() { return this },
  lean: async () => storedSalarySavings.filter((saving) => {
    if (query.ownerUserId && saving.ownerUserId !== query.ownerUserId) return false
    if (query.id?.$ne && saving.id === query.id.$ne) return false
    const investmentIds = query['investmentAllocations.investmentId']?.$in
    return !investmentIds || saving.investmentAllocations.some((link) => investmentIds.includes(link.investmentId))
  }),
})
SalarySaving.create = async (payload) => {
  const saving = { ...payload, _id: `db-${storedSalarySavings.length + 1}` }
  storedSalarySavings.push(saving)
  return { toObject: () => saving }
}
SalarySaving.countDocuments = async (query) => storedSalarySavings.filter((saving) =>
  saving.ownerUserId === query.ownerUserId &&
  saving.investmentAllocations.some((link) => link.investmentId === 'investment-1'),
).length

const salarySaving = (overrides = {}) => ({
  id: 'salary-1',
  salaryMonth: '2026-04',
  amount: 1000,
  unavailable: [{ id: 'unavailable-1', amount: 100, reason: 'Expense' }],
  investmentAllocations: [{ id: 'allocation-1', investmentId: 'deposit-1', amount: 700 }],
  notes: '',
  ...overrides,
})

const validDeposit = (overrides = {}) => ({
  rowNumber: 2,
  row: {},
  parseError: '',
  payload: {
    id: 'deposit-1',
    holderName: 'Owner',
    bankName: 'Bank',
    instrumentType: 'FD',
    investmentDate: '2026-01-01',
    maturityDate: '2027-01-01',
    principalAmount: 1000,
    allocations: [],
    cashSettlements: [],
    ...overrides,
  },
})

const validate = (salarySavings, deposits = [], overrides = {}) => validateBackupSnapshot({
  metadataRows: [
    { Field: 'Backup type', Value: 'YieldFlow full backup' },
    { Field: 'Workbook version', Value: '2' },
    { Field: 'Investment count', Value: String(deposits.length) },
    { Field: 'Salary savings count', Value: String(salarySavings.length) },
    { Field: 'Owner count', Value: '1' },
    { Field: 'Institution count', Value: '1' },
    { Field: 'Branch count', Value: '0' },
    { Field: 'Instrument type count', Value: '1' },
    { Field: 'Portfolio owner user ID', Value: ownerUserId },
    { Field: 'Portfolio label', Value: 'Test Owner' },
  ],
  masterData: {
    owners: [{ name: 'Owner' }],
    institutions: [{ name: 'Bank', branches: [] }],
    instrumentTypes: [{ name: 'FD' }],
  },
  deposits,
  salarySavings,
  salarySavingsSheetPresent: true,
  authenticatedOwnerUserId: ownerUserId,
  recordCounts: {
    investmentCount: deposits.length,
    salarySavingsCount: salarySavings.length,
    ownerCount: 1,
    institutionCount: 1,
    branchCount: 0,
    instrumentTypeCount: 1,
  },
  ...overrides,
})

test('investment import parser reads xlsx rows and preserves date and numeric cell values', async () => {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('Investments')
  worksheet.addRow(['Holder', 'Investment Date', 'Principal Amount'])
  worksheet.addRow(['Owner', new Date('2026-04-01T00:00:00.000Z'), 1000])

  const { rows } = await parseImportWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()))

  assert.deepEqual(rows, [{
    Holder: 'Owner',
    'Investment Date': new Date('2026-04-01T00:00:00.000Z'),
    'Principal Amount': 1000,
  }])
})

test('ExcelJS streaming reader and writer remain compatible with patched archive dependencies', async () => {
  const output = new PassThrough()
  const workbookChunksPromise = (async () => {
    const chunks = []
    for await (const chunk of output) chunks.push(chunk)
    return Buffer.concat(chunks)
  })()
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: output })
  writer.addWorksheet('Compatibility').addRow(['stream round trip']).commit()
  await writer.commit()

  const workbookBuffer = await workbookChunksPromise
  assert.ok(workbookBuffer.length > 0, 'streaming writer should produce an XLSX archive')

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([workbookBuffer]))
  const importedValues = []
  for await (const worksheet of reader) {
    for await (const row of worksheet) {
      importedValues.push(row.getCell(1).value)
    }
  }

  assert.deepEqual(importedValues, ['stream round trip'])
})

test('import date normalization preserves Excel serial date boundaries', () => {
  assert.equal(normalizeImportDate(1), '1900-01-01')
  assert.equal(normalizeImportDate(59), '1900-02-28')
  assert.equal(normalizeImportDate(60), '1900-03-01')
  assert.equal(normalizeImportDate(61), '1900-03-01')
  assert.equal(normalizeImportDate('2026-02-30'), '')
  assert.equal(normalizeImportDate('31/04/2026'), '')
})

test('cash source resolver distinguishes maturity and net interest cash', () => {
  const todayYmd = '2026-11-28'
  const maturitySource = {
    id: 'maturity-source',
    ownerUserId,
    status: 'Closed',
    maturityDate: '2026-12-31',
    closureDate: '2026-11-01',
    maturityAfterTax: 100000,
  }
  const interestSource = {
    id: 'interest-source',
    ownerUserId,
    status: 'Open',
    payoutMode: 'quarterly-fy',
    interestPayoutBeforeTds: 1000,
    interestPayoutAfterTds: 900,
    investmentDate: '2025-04-01',
    maturityDate: '2027-04-01',
  }

  const maturity = resolveCashSourceEvent({
    deposits: [maturitySource, interestSource],
    ownerUserId,
    eventId: 'maturity:maturity-source',
    todayYmd,
  })
  assert.equal(maturity.valid, true)
  assert.equal(maturity.eligibleNetAmount, 100000)

  const interest = resolveCashSourceEvent({
    deposits: [maturitySource, interestSource],
    ownerUserId,
    eventId: 'interest:interest-source:2026-09-30',
    todayYmd,
  })
  assert.equal(interest.valid, true)
  assert.equal(interest.eligibleNetAmount, 900)

  const unknown = resolveCashSourceEvent({
    deposits: [maturitySource],
    ownerUserId,
    eventId: 'maturity:missing',
    todayYmd,
  })
  assert.equal(unknown.valid, false)

  const future = resolveCashSourceEvent({
    deposits: [{
      ...maturitySource,
      closureDate: '2026-12-01',
      maturityDate: '2026-12-01',
    }],
    ownerUserId,
    eventId: 'maturity:maturity-source',
    todayYmd,
  })
  assert.equal(future.valid, false)

  const missingOwner = resolveCashSourceEvent({
    deposits: [{
      ...maturitySource,
      ownerUserId: '',
    }],
    ownerUserId,
    eventId: 'maturity:maturity-source',
    todayYmd,
  })
  assert.equal(missingOwner.valid, false)
  assert.equal(missingOwner.reasonCode, 'MISSING_OWNER')
})

test('portfolio cash validator rejects duplicate, cross-portfolio and over-capacity references', () => {
  const source = {
    id: 'cash-source',
    ownerUserId,
    status: 'Closed',
    maturityDate: '2026-11-01',
    closureDate: '2026-11-01',
    maturityAfterTax: 100000,
  }

  const duplicate = validatePortfolioCashIntegrity({
    deposits: [{
      id: 'destination',
      ownerUserId,
      allocations: [
        { eventId: 'maturity:cash-source', amount: 40000 },
        { eventId: 'maturity:cash-source', amount: 40000 },
      ],
    }, source],
    ownerUserId,
    todayYmd: '2026-11-28',
  })
  assert.equal(duplicate.valid, false)
  assert.ok(duplicate.issues.some((message) => message.includes('duplicates allocation')))

  const overCapacity = validatePortfolioCashIntegrity({
    deposits: [
      { id: 'destination-a', ownerUserId, allocations: [{ eventId: 'maturity:cash-source', amount: 60000 }] },
      { id: 'destination-b', ownerUserId, allocations: [{ eventId: 'maturity:cash-source', amount: 60000 }] },
      source,
    ],
    ownerUserId,
    todayYmd: '2026-11-28',
  })
  assert.equal(overCapacity.valid, false)
  assert.ok(overCapacity.issues.some((message) => message.includes('over-consumed')))

  const crossPortfolio = validatePortfolioCashIntegrity({
    deposits: [{
      id: 'destination',
      ownerUserId,
      allocations: [{ eventId: 'maturity:foreign-source', amount: 1000 }],
    }, {
      ...source,
      id: 'foreign-source',
      ownerUserId: '65f000000000000000000999',
    }],
    ownerUserId,
    todayYmd: '2026-11-28',
  })
  assert.equal(crossPortfolio.valid, false)
  assert.ok(crossPortfolio.issues.some((message) => message.includes('different portfolio')))
})

test('portfolio cash validator includes settlements and supports allocation release', () => {
  const source = {
    id: 'cash-source',
    ownerUserId,
    status: 'Closed',
    maturityDate: '2026-11-01',
    closureDate: '2026-11-01',
    maturityAfterTax: 100000,
  }

  const allocationsPlusSettlements = validatePortfolioCashIntegrity({
    deposits: [
      { ...source, ownerUserId, cashSettlements: [{ eventId: 'maturity:cash-source', amount: 60000 }] },
      { id: 'destination', ownerUserId, allocations: [{ eventId: 'maturity:cash-source', amount: 50000 }] },
    ],
    ownerUserId,
    todayYmd: '2026-11-28',
  })
  assert.equal(allocationsPlusSettlements.valid, false)
  assert.ok(allocationsPlusSettlements.issues.some((message) => message.includes('over-consumed')))

  const validPartial = validatePortfolioCashIntegrity({
    deposits: [
      { ...source, ownerUserId, cashSettlements: [{ eventId: 'maturity:cash-source', amount: 20000 }] },
      { id: 'destination', ownerUserId, allocations: [{ eventId: 'maturity:cash-source', amount: 50000 }] },
    ],
    ownerUserId,
    todayYmd: '2026-11-28',
  })
  assert.equal(validPartial.valid, true)

  const released = validatePortfolioCashIntegrity({
    deposits: [
      { ...source, ownerUserId, cashSettlements: [] },
      { id: 'destination', ownerUserId, allocations: [] },
    ],
    ownerUserId,
    todayYmd: '2026-11-28',
  })
  assert.equal(released.valid, true)
})

test('investment import rejects invalid financial values and date relationships', () => {
  const baseRow = {
    Holder: 'Owner',
    'Bank or Issuer': 'Example Bank',
    'Account or Certificate No': 'EX-1',
    'Instrument Type': 'FD',
    'Principal Amount': 100000,
    'Investment Date': '2026-04-01',
    'Maturity Date': '2027-04-01',
    Status: 'Open',
  }

  const negativePrincipal = validateAndNormalizeImportRows({
    rows: [{ ...baseRow, 'Principal Amount': -1 }],
    existingDeposits: [],
  })
  assert.ok(negativePrincipal.rows[0].errors.some((message) => message.includes('Principal Amount')))

  const invalidDate = validateAndNormalizeImportRows({
    rows: [{ ...baseRow, 'Investment Date': '2026-02-30' }],
    existingDeposits: [],
  })
  assert.ok(invalidDate.rows[0].errors.some((message) => message.includes('Investment Date')))

  const maturityBeforeInvestment = validateAndNormalizeImportRows({
    rows: [{ ...baseRow, 'Maturity Date': '2026-03-31' }],
    existingDeposits: [],
  })
  assert.ok(maturityBeforeInvestment.rows[0].errors.some((message) => message.includes('Maturity Date')))

  const invalidNumeric = validateAndNormalizeImportRows({
    rows: [{ ...baseRow, 'Interest Rate %': 'not-a-number' }],
    existingDeposits: [],
  })
  assert.ok(invalidNumeric.rows[0].errors.some((message) => message.includes('Interest Rate %')))

  const netOverGross = validateAndNormalizeImportRows({
    rows: [{
      ...baseRow,
      'Amount at Maturity Before TDS': 100000,
      'Amount Received at Maturity': 100001,
      'Interest Paid Before TDS': 100,
      'Amount Received Each Payout': 101,
    }],
    existingDeposits: [],
  })
  assert.ok(netOverGross.rows[0].errors.some((message) => message.includes('maturity proceeds')))
  assert.ok(netOverGross.rows[0].errors.some((message) => message.includes('interest payout')))
})

test('investment PUT accepts partial updates and preserves omitted fields', async () => {
  const originals = {
    findOne: Deposit.findOne,
    findOneAndUpdate: Deposit.findOneAndUpdate,
  }
  const existing = {
    id: 'investment-partial',
    ownerUserId,
    srNo: 7,
    parentInvestmentId: '',
    holderName: 'Owner',
    bankName: 'Example Bank',
    principalAmount: 100000,
    interestRate: 7,
    investmentDate: '2026-04-01',
    maturityDate: '2027-04-01',
    maturityBeforeTax: 120000,
    maturityAfterTax: 110000,
    status: 'Open',
    isDeleted: false,
    notes: 'Before',
  }
  let appliedUpdate
  Deposit.findOne = () => ({ lean: async () => ({ ...existing }) })
  Deposit.findOneAndUpdate = (_query, update) => ({
    lean: async () => {
      appliedUpdate = update
      return { ...existing, ...update }
    },
  })

  try {
    const ordinary = await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ notes: 'After', isDeleted: false })
      .expect(200)
    assert.equal(ordinary.body.notes, 'After')
    assert.equal(ordinary.body.principalAmount, existing.principalAmount)
    assert.equal(ordinary.body.investmentDate, existing.investmentDate)
    assert.equal(ordinary.body.maturityBeforeTax, existing.maturityBeforeTax)
    assert.equal(appliedUpdate.notes, 'After')
    assert.equal(Object.prototype.hasOwnProperty.call(appliedUpdate, 'principalAmount'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(appliedUpdate, 'investmentDate'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(appliedUpdate, 'isDeleted'), false)

    await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ isDeleted: true })
      .expect(400)

    await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ principalAmount: 0 })
      .expect(400)

    for (const payload of [
      { principalAmount: '' },
      { investmentDate: '' },
      { maturityDate: '' },
      { investmentDate: '2026-02-30' },
      { maturityDate: '2026-02-30' },
    ]) {
      await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
        .set('Origin', 'https://app.example.test')
        .send(payload)
        .expect(400)
    }

    await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ maturityAfterTax: 125000 })
      .expect(400)

    const grossRestore = await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ maturityBeforeTax: 130000 })
      .expect(200)
    assert.equal(grossRestore.body.maturityBeforeTax, 130000)
    assert.equal(grossRestore.body.maturityAfterTax, existing.maturityAfterTax)

    await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ ownerUserId })
      .expect(400)

    await authenticatedRequest('put', `/api/deposits/investment-partial?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ id: 'different-id', notes: 'Rejected' })
      .expect(400)
  } finally {
    Deposit.findOne = originals.findOne
    Deposit.findOneAndUpdate = originals.findOneAndUpdate
  }
})

test('tax estimation API applies the requested financial year', async () => {
  const MasterData = mongoose.model('MasterData')
  const originals = {
    depositFind: Deposit.find,
    masterFindOne: MasterData.findOne,
  }
  Deposit.find = () => ({
    lean: async () => [{
      id: 'tax-fy-investment',
      ownerUserId,
      holderName: 'Owner',
      bankName: 'Example Bank',
      instrumentType: 'FD',
      principalAmount: 200000,
      interestRate: 7,
      investmentDate: '2026-04-01',
      maturityDate: '2028-04-01',
      status: 'Open',
      payoutMode: 'on-maturity',
      calculationFrequency: 'QUARTERLY',
      isDeleted: false,
    }],
  })
  MasterData.findOne = () => ({
    session() { return this },
    lean: async () => ({
      owners: [{ id: 'owner-1', name: 'Owner', ownerType: 'Individual', taxSlabRate: 30 }],
    }),
  })

  try {
    const firstYear = await authenticatedRequest(
      'get',
      `/api/tax-estimation?fy=2026-27&ownerUserId=${ownerUserId}`,
    ).expect(200)
    const secondYear = await authenticatedRequest(
      'get',
      `/api/tax-estimation?fy=2027-28&ownerUserId=${ownerUserId}`,
    ).expect(200)
    const outsideYear = await authenticatedRequest(
      'get',
      `/api/tax-estimation?fy=2029-30&ownerUserId=${ownerUserId}`,
    ).expect(200)

    assert.equal(firstYear.body.fy, '2026-27')
    assert.equal(secondYear.body.fy, '2027-28')
    assert.equal(outsideYear.body.fy, '2029-30')
    assert.ok(firstYear.body.consolidatedPortfolioSummary.totalEstimatedTaxableInterest > 0)
    assert.ok(secondYear.body.consolidatedPortfolioSummary.totalEstimatedTaxableInterest > 0)
    assert.notEqual(
      firstYear.body.consolidatedPortfolioSummary.totalEstimatedTaxableInterest,
      secondYear.body.consolidatedPortfolioSummary.totalEstimatedTaxableInterest,
    )
    assert.equal(outsideYear.body.consolidatedPortfolioSummary.totalEstimatedTaxableInterest, 0)
  } finally {
    Deposit.find = originals.depositFind
    MasterData.findOne = originals.masterFindOne
  }
})

test('investment PUT enforces portfolio-wide cash capacity', async () => {
  const originals = {
    depositFind: Deposit.find,
    depositFindOne: Deposit.findOne,
    depositFindOneAndUpdate: Deposit.findOneAndUpdate,
  }
  const source = {
    id: 'cash-source-api',
    ownerUserId,
    status: 'Closed',
    maturityDate: '2026-11-01',
    closureDate: '2026-11-01',
    maturityBeforeTax: 110000,
    maturityAfterTax: 100000,
  }
  const destination = {
    id: 'cash-destination-api',
    ownerUserId,
    status: 'Open',
    principalAmount: 50000,
    investmentDate: '2026-11-02',
    maturityDate: '2027-11-02',
    maturityBeforeTax: '',
    maturityAfterTax: '',
    allocations: [],
  }
  let portfolio = [source, destination]

  Deposit.find = (query = {}) => ({
    lean: async () => portfolio.filter((deposit) =>
      (!query.ownerUserId || deposit.ownerUserId === query.ownerUserId),
    ),
  })
  Deposit.findOne = (query = {}) => ({
    lean: async () => portfolio.find((deposit) =>
      (!query.id || deposit.id === query.id) &&
      (!query.ownerUserId || deposit.ownerUserId === query.ownerUserId),
    ) || null,
  })
  Deposit.findOneAndUpdate = (query, update) => ({
    lean: async () => {
      const index = portfolio.findIndex((deposit) => deposit.id === query.id)
      if (index < 0) return null
      portfolio[index] = { ...portfolio[index], ...update }
      return portfolio[index]
    },
  })

  try {
    await authenticatedRequest('put', `/api/deposits/cash-destination-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ allocations: [{ eventId: 'maturity:cash-source-api', amount: 40000 }] })
      .expect(200)

    await authenticatedRequest('put', `/api/deposits/cash-destination-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ allocations: [{ eventId: 'maturity:cash-source-api', amount: 110000 }] })
      .expect(400)

    await authenticatedRequest('put', `/api/deposits/cash-destination-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ allocations: [{ eventId: 'maturity:cash-source-api', amount: 40000 }, { eventId: 'maturity:cash-source-api', amount: 10000 }] })
      .expect(400)

    await authenticatedRequest('put', `/api/deposits/cash-destination-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ allocations: [{ eventId: 'maturity:unknown-source', amount: 1000 }] })
      .expect(400)

    await authenticatedRequest('put', `/api/deposits/cash-destination-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ allocations: [] })
      .expect(200)

    await authenticatedRequest('put', `/api/deposits/cash-destination-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ allocations: [{ eventId: 'maturity:cash-source-api', amount: 40000 }] })
      .expect(200)

    await authenticatedRequest('put', `/api/deposits/cash-source-api?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({ maturityAfterTax: 30000 })
      .expect(400)
  } finally {
    Deposit.find = originals.depositFind
    Deposit.findOne = originals.depositFindOne
    Deposit.findOneAndUpdate = originals.depositFindOneAndUpdate
  }
})

test('salary savings financial years include April through March boundaries', () => {
  const savings = [
    { salaryMonth: '2026-03' },
    { salaryMonth: '2026-04' },
    { salaryMonth: '2027-03' },
    { salaryMonth: '2027-04' },
  ]

  assert.deepEqual(
    filterSavingsByFinancialYear(savings, '2026-27').map((item) => item.salaryMonth),
    ['2026-04', '2027-03'],
  )
})

test('renewed salary allocations include the successor investment display label', () => {
  assert.deepEqual(createRenewedInvestmentAllocation(
    'salary-2026-04',
    {
      id: 'fd-1793554719134-sbilk6',
      bankName: 'SBI',
      accountNumber: 'SBI-FD-9524',
      investmentDate: '2026-10-01',
      status: 'Open',
      parentInvestmentId: 'old-investment',
    },
    { id: 'old-investment', bankName: 'SBI', accountNumber: 'SBI-FD-1234' },
    '168850',
  ), {
    id: 'fd-1793554719134-sbilk6-salary-2026-04',
    investmentId: 'fd-1793554719134-sbilk6',
    amount: 168850,
    investmentLabel: 'SBI · SBI-FD-9524',
    investmentDate: '2026-10-01',
    investmentStatus: 'Open',
    parentInvestmentId: 'old-investment',
    parentInvestmentLabel: 'SBI · SBI-FD-1234',
  })
})

test('salary summaries total targets, invested, unavailable, and remaining amounts', () => {
  assert.deepEqual(summarizeSavings([
    { amount: 1000, investedAmount: 700, unavailableAmount: 100, remainingAmount: 200 },
    { amount: 500, investedAmount: 200, unavailableAmount: 0, remainingAmount: 300 },
  ]), { savings: 1500, invested: 900, unavailable: 100, remaining: 500 })
})

test('salary totals count only current investment generations and retain closed funding history', () => {
  const saving = {
    amount: 1000,
    unavailable: [{ amount: 100, reason: 'Expense' }],
    investmentAllocations: [
      { id: 'old-link', investmentId: 'old-investment', amount: 500 },
      { id: 'middle-link', investmentId: 'middle-investment', amount: 100 },
      { id: 'new-link', investmentId: 'new-investment', amount: 250 },
    ],
  }
  const investments = [
    { id: 'old-investment', status: 'Closed' },
    { id: 'middle-investment', status: 'Closed' },
    { id: 'new-investment', status: 'Open' },
  ]

  const allocations = splitInvestmentAllocations(saving, investments)
  assert.deepEqual(allocations.current, [
    { id: 'new-link', investmentId: 'new-investment', amount: 250, isHistorical: false },
  ])
  assert.deepEqual(allocations.history.map((link) => link.investmentId), [
    'old-investment',
    'middle-investment',
  ])
  assert.deepEqual(summarizeSavings([saving], investments), {
    savings: 1000,
    invested: 250,
    unavailable: 100,
    remaining: 650,
  })
})

test('investment salary funding only includes links to the selected investment', () => {
  assert.deepEqual(summarizeInvestmentSalaryFunding([
    { salaryMonth: '2026-04', investmentAllocations: [{ investmentId: 'deposit-1', amount: 300 }] },
    { salaryMonth: '2026-05', investmentAllocations: [{ investmentId: 'deposit-1', amount: 200 }, { investmentId: 'deposit-2', amount: 900 }] },
  ], 'deposit-1', 1000), {
    total: 500,
    outsideAmount: 500,
    links: [{ salaryMonth: '2026-04', amount: 300 }, { salaryMonth: '2026-05', amount: 200 }],
  })
})

test('maturity-funded investments inherit salary attribution in proportion to maturity cash reinvested', () => {
  const savings = [{
    id: 'salary-april',
    salaryMonth: '2026-04',
    amount: 900,
    unavailable: [{ amount: 100 }],
    investmentAllocations: [{ id: 'source-salary-link', investmentId: 'source', amount: 700 }],
  }]
  const investments = [
    { id: 'source', principalAmount: 1000, maturityAfterTax: 1200, status: 'Closed' },
    {
      id: 'destination',
      principalAmount: 600,
      status: 'Open',
      allocations: [{ eventId: 'maturity:source', amount: 600 }],
    },
  ]

  const attributed = deriveMaturitySalaryAllocations(savings, investments)
  const destinationLink = attributed[0].investmentAllocations.find(
    (allocation) => allocation.investmentId === 'destination',
  )

  assert.equal(destinationLink.amount, 350)
  assert.equal(destinationLink.isMaturityAttributed, true)
  assert.deepEqual(summarizeSavings(attributed, investments), {
    savings: 900,
    invested: 350,
    unavailable: 100,
    remaining: 450,
  })
  assert.deepEqual(summarizeInvestmentSalaryFunding(
    attributed,
    'destination',
    600,
    investments,
  ), {
    total: 350,
    outsideAmount: 250,
    links: [{ salaryMonth: '2026-04', amount: 350, isMaturityAttributed: true }],
  })

  const editedInvestments = investments.map((investment) =>
    investment.id === 'destination'
      ? { ...investment, allocations: [{ eventId: 'maturity:source', amount: 300 }] }
      : investment,
  )
  const edited = deriveMaturitySalaryAllocations(savings, editedInvestments)
  assert.equal(
    edited[0].investmentAllocations.find((allocation) => allocation.investmentId === 'destination').amount,
    175,
  )
})

test('maturity salary attribution follows reinvestment chains and respects explicit salary links', () => {
  const savings = [{
    id: 'salary-may',
    salaryMonth: '2026-05',
    amount: 1000,
    unavailable: [],
    investmentAllocations: [{ id: 'original-link', investmentId: 'original', amount: 400 }],
  }]
  const investments = [
    { id: 'original', principalAmount: 1000, maturityAfterTax: 1000, status: 'Closed' },
    {
      id: 'middle',
      principalAmount: 1000,
      maturityAfterTax: 1000,
      status: 'Closed',
      allocations: [{ eventId: 'maturity:original', amount: 1000 }],
    },
    {
      id: 'final',
      principalAmount: 500,
      status: 'Open',
      allocations: [{ eventId: 'maturity:middle', amount: 500 }],
    },
  ]

  const attributed = deriveMaturitySalaryAllocations(savings, investments)
  assert.equal(
    attributed[0].investmentAllocations.find((allocation) => allocation.investmentId === 'middle').amount,
    400,
  )
  assert.equal(
    attributed[0].investmentAllocations.find((allocation) => allocation.investmentId === 'final').amount,
    200,
  )

  const explicitlyLinked = deriveMaturitySalaryAllocations([{
    ...savings[0],
    investmentAllocations: [
      ...savings[0].investmentAllocations,
      { id: 'explicit-final-link', investmentId: 'final', amount: 100 },
    ],
  }], investments)
  const finalLinks = explicitlyLinked[0].investmentAllocations.filter(
    (allocation) => allocation.investmentId === 'final',
  )
  assert.deepEqual(finalLinks.map((allocation) => allocation.amount), [100])
  assert.equal(finalLinks[0].isMaturityAttributed, undefined)
})

test('derived maturity links respect salary-month and destination principal limits', () => {
  const savings = [{
    id: 'salary-june',
    salaryMonth: '2026-06',
    amount: 1000,
    unavailable: [{ amount: 100 }],
    investmentAllocations: [
      { id: 'source-link', investmentId: 'source', amount: 700 },
      { id: 'other-current-link', investmentId: 'other', amount: 800 },
    ],
  }]
  const investments = [
    { id: 'source', principalAmount: 1000, maturityAfterTax: 700, status: 'Closed' },
    { id: 'other', principalAmount: 800, status: 'Open' },
    {
      id: 'destination',
      principalAmount: 600,
      status: 'Open',
      allocations: [{ eventId: 'maturity:source', amount: 700 }],
    },
  ]

  const attributed = deriveMaturitySalaryAllocations(savings, investments)
  const destinationLink = attributed[0].investmentAllocations.find(
    (allocation) => allocation.investmentId === 'destination',
  )
  assert.equal(destinationLink.amount, 100)
  assert.equal(summarizeSavings(attributed, investments).invested, 900)
  assert.equal(summarizeSavings(attributed, investments).remaining, 0)
})

test('backup parser preserves malformed salary rows for validation', async () => {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Metadata').addRows([['Field', 'Value']])
  workbook.addWorksheet('Owners').addRows([['ID', 'Name']])
  workbook.addWorksheet('Institutions').addRows([['ID', 'Name']])
  workbook.addWorksheet('Branches').addRows([['Institution ID', 'Branch ID']])
  workbook.addWorksheet('InstrumentTypes').addRows([['ID', 'Name']])
  workbook.addWorksheet('Deposits').addRows([['Investment ID']])
  workbook.addWorksheet('Salary Savings').addRows([
    ['Record Data'],
    [JSON.stringify(salarySaving({ investmentAllocations: [] }))],
    ['{invalid json'],
  ])

  const parsed = await parseBackupWorkbook(await workbook.xlsx.writeBuffer())

  assert.equal(parsed.salarySavings.length, 2)
  assert.equal(parsed.salarySavings[1].rowNumber, 3)
  assert.match(parsed.salarySavings[1].parseError, /Could not read/)
  assert.equal(validateBackupSnapshot(parsed).hasErrors, true)
})

test('backup validation accepts valid salary savings with matching investment references', () => {
  const result = validate([salarySaving()], [validDeposit()])

  assert.equal(result.hasErrors, false, JSON.stringify({ errors: result.errors, rowErrors: result.rowErrors }))
  assert.deepEqual(result.snapshot.salarySavings, [salarySaving()])
  assert.equal(result.summary.salarySavingsCount, 1)
})

test('backup validation rejects duplicate months and salary allocations over target', () => {
  const result = validate([
    { rowNumber: 2, payload: salarySaving() },
    { rowNumber: 3, payload: salarySaving({ id: 'salary-2', amount: 500 }) },
  ], [validDeposit()])

  assert.equal(result.hasErrors, true)
  assert.ok(result.errors.some((message) => message.includes('appears more than once')))
  assert.ok(result.errors.some((message) => message.includes('cannot exceed the monthly savings amount')))
})

test('backup validation warns about questionable legacy financial values without blocking restoration', () => {
  const legacy = validDeposit({
    maturityBeforeTax: 100,
    maturityAfterTax: 101,
    tdsPercent: 101,
    tdsAmount: -5,
  })
  legacy.payload.id = 'deposit-1'
  legacy.payload.status = 'Open'
  const result = validate([salarySaving({ investmentAllocations: [] })], [legacy])

  assert.equal(result.hasErrors, false, JSON.stringify({ errors: result.errors, rowErrors: result.rowErrors, warnings: result.warnings }))
  assert.ok(result.warnings.some((warning) => warning.includes('net maturity proceeds exceed gross')))
  assert.ok(result.warnings.some((warning) => warning.includes('TDS percentage')))
  assert.ok(result.warnings.some((warning) => warning.includes('TDS amount')))
})

test('backup validation rejects missing investment references and principal over-allocation', () => {
  const missingReference = validate([salarySaving()], [])
  assert.equal(missingReference.hasErrors, true)
  assert.ok(missingReference.errors.some((message) => message.includes('not present as a valid investment')))

  const overAllocated = validate([
    { rowNumber: 2, payload: salarySaving({ investmentAllocations: [{ investmentId: 'deposit-1', amount: 700 }] }) },
    { rowNumber: 3, payload: salarySaving({ id: 'salary-2', salaryMonth: '2026-05', unavailable: [], investmentAllocations: [{ investmentId: 'deposit-1', amount: 700 }] }) },
  ], [validDeposit({ principalAmount: 1000 })])
  assert.equal(overAllocated.hasErrors, true)
  assert.ok(overAllocated.errors.some((message) => message.includes('exceed its principal amount')))

  const unsupportedField = validate([
    { rowNumber: 2, payload: { ...salarySaving({ investmentAllocations: [] }), unrecognized: true } },
  ], [validDeposit()])
  assert.equal(unsupportedField.hasErrors, true)
  assert.ok(unsupportedField.errors.some((message) => message.includes('unsupported or invalid fields')))
})

test('backup cash references require an authenticated destination owner', () => {
  const source = validDeposit({
    id: 'cash-source',
    status: 'Closed',
    investmentDate: '2024-01-01',
    maturityDate: '2026-01-01',
    closureDate: '2026-01-01',
    maturityBeforeTax: 1100,
    maturityAfterTax: 1000,
  })
  const destination = validDeposit({
    id: 'cash-destination',
    allocations: [{ eventId: 'maturity:cash-source', amount: 500 }],
  })
  const result = validate([], [source, destination], { authenticatedOwnerUserId: '' })

  assert.equal(result.hasErrors, true)
  assert.ok(result.errors.some((message) =>
    message.includes('authenticated destination portfolio owner'),
  ))
})

test('legacy version 1 backup preserves existing salary savings when links still validate', () => {
  const existingSaving = {
    ...salarySaving(),
    createdAt: new Date('2026-04-03T10:00:00.000Z'),
    updatedAt: new Date('2026-04-04T10:00:00.000Z'),
  }
  const result = validate([], [validDeposit()], {
    metadataRows: [
      { Field: 'Backup type', Value: 'YieldFlow full backup' },
      { Field: 'Workbook version', Value: '1' },
      { Field: 'Investment count', Value: '1' },
      { Field: 'Owner count', Value: '1' },
      { Field: 'Institution count', Value: '1' },
      { Field: 'Instrument type count', Value: '1' },
      { Field: 'Portfolio owner user ID', Value: ownerUserId },
    ],
    salarySavingsSheetPresent: false,
    recordCounts: {
      investmentCount: 1,
      ownerCount: 1,
      institutionCount: 1,
      instrumentTypeCount: 1,
    },
    existingSalarySavings: [existingSaving],
  })

  assert.equal(result.hasErrors, false, JSON.stringify({ errors: result.errors, rowErrors: result.rowErrors }))
  assert.deepEqual(result.snapshot.salarySavings, [existingSaving])
  assert.equal(result.summary.preservedExistingSalarySavingsCount, 1)
  assert.equal(result.warnings.length, 1)
})

test('backup validation rejects missing version, metadata count mismatch, and invalid calendar dates', () => {
  const missingVersion = validate([], [validDeposit()], {
    metadataRows: [{ Field: 'Backup type', Value: 'YieldFlow full backup' }],
  })
  assert.ok(missingVersion.errors.some((message) => message.includes('version is missing')))

  const countMismatch = validate([], [validDeposit()], {
    metadataRows: [
      { Field: 'Backup type', Value: 'YieldFlow full backup' },
      { Field: 'Workbook version', Value: '2' },
      { Field: 'Investment count', Value: '2' },
      { Field: 'Salary savings count', Value: '0' },
      { Field: 'Owner count', Value: '1' },
      { Field: 'Institution count', Value: '1' },
      { Field: 'Branch count', Value: '0' },
      { Field: 'Instrument type count', Value: '1' },
    ],
  })
  assert.ok(countMismatch.errors.some((message) => message.includes('Investment count')))

  const invalidDate = validate([], [validDeposit({ investmentDate: '2026-02-31' })])
  assert.ok(invalidDate.rowErrors[0].messages.some((message) => message.includes('Investment date')))
})

test('current backup format exports and validates investment and salary data', async () => {
  const investment = {
    ...validDeposit().payload,
    ownerUserId,
    createdAt: new Date('2026-01-02T03:04:05.000Z'),
    updatedAt: new Date('2026-02-03T04:05:06.000Z'),
    payoutMode: 'quarterly-fy',
    interestPayoutSchedule: 'prorated-boundaries-v1',
    interestPayoutOverrides: [{ key: 'first', grossAmount: 125, netAmount: 112.5 }],
    interestPayoutBeforeTds: 300,
    interestPayoutAfterTds: 270,
    allocations: [],
    cashSettlements: [],
  }
  const saving = {
    ...salarySaving({ investmentAllocations: [{ id: 'allocation-1', investmentId: 'deposit-1', amount: 700 }] }),
    ownerUserId,
    createdAt: new Date('2026-04-01T00:00:00.000Z'),
    updatedAt: new Date('2026-04-02T00:00:00.000Z'),
  }
  const workbookBuffer = await buildBackupWorkbookBuffer({
    portfolioLabel: 'Test Owner',
    ownerUserId,
    deposits: [investment],
    masterData: {
      owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
      institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
      instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
    },
    salarySavings: [saving],
  })
  const parsed = await parseBackupWorkbook(workbookBuffer)
  const result = validateBackupSnapshot({
    ...parsed,
    authenticatedOwnerUserId: ownerUserId,
  })

  assert.equal(result.hasErrors, false, result.errors.join(' '))
  assert.equal(parsed.salarySavingsSheetPresent, true)
  assert.equal(result.summary.salarySavingsCount, 1)
  assert.equal(result.sourcePortfolio.ownerUserId, ownerUserId)
  assert.equal(result.snapshot.deposits[0].interestPayoutSchedule, 'prorated-boundaries-v1')
  assert.deepEqual(result.snapshot.deposits[0].interestPayoutOverrides, [
    { key: 'first', grossAmount: 125, netAmount: 112.5 },
  ])
  assert.equal(result.snapshot.deposits[0].createdAt, investment.createdAt.toISOString())
  assert.equal(result.snapshot.salarySavings[0].createdAt, saving.createdAt.toISOString())
})

test('version 3 backup preserves parent lineage and closed salary links without double-counting', async () => {
  const parent = {
    ...validDeposit().payload,
    id: 'parent-investment',
    status: 'Closed',
    closureDate: '2026-10-01',
    maturityAfterTax: 1000,
  }
  const successor = {
    ...validDeposit().payload,
    id: 'successor-investment',
    parentInvestmentId: parent.id,
    status: 'Open',
    principalAmount: 400,
    allocations: [{ eventId: 'maturity:parent-investment', amount: 400 }],
  }
  const saving = {
    ...salarySaving({
      amount: 1000,
      unavailable: [{ id: 'unavailable-1', amount: 100, reason: 'Expense' }],
      investmentAllocations: [
        { id: 'old-link', investmentId: parent.id, amount: 600 },
        { id: 'new-link', investmentId: successor.id, amount: 400 },
      ],
    }),
    ownerUserId,
  }
  const workbookBuffer = await buildBackupWorkbookBuffer({
    portfolioLabel: 'Test Owner',
    ownerUserId,
    deposits: [parent, successor],
    masterData: {
      owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
      institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
      instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
    },
    salarySavings: [saving],
  })
  const parsed = await parseBackupWorkbook(workbookBuffer)
  const result = validateBackupSnapshot({
    ...parsed,
    authenticatedOwnerUserId: ownerUserId,
  })

  assert.equal(parsed.metadataRows.find((row) => row.Field === 'Workbook version').Value, '3')
  assert.equal(result.hasErrors, false, JSON.stringify({ errors: result.errors, rowErrors: result.rowErrors }))
  assert.equal(result.snapshot.deposits[1].parentInvestmentId, parent.id)
  assert.deepEqual(result.snapshot.salarySavings[0].investmentAllocations, saving.investmentAllocations)
})

test('backup validation rejects missing, open, self-referencing, and cyclic investment parents', () => {
  const missingParent = validate([], [
    validDeposit({ parentInvestmentId: 'missing-parent' }),
  ])
  assert.ok(missingParent.rowErrors.some((row) => row.messages.some((message) => message.includes('Parent investment'))))

  const openParent = validate([], [
    validDeposit({ id: 'parent-open', status: 'Open' }),
    validDeposit({ id: 'child-open-parent', parentInvestmentId: 'parent-open' }),
  ])
  assert.ok(openParent.rowErrors.some((row) => row.messages.some((message) => message.includes('must be closed'))))

  const selfParent = validate([], [
    validDeposit({ parentInvestmentId: 'deposit-1' }),
  ])
  assert.ok(selfParent.rowErrors.some((row) => row.messages.some((message) => message.includes('own parent'))))

  const cycle = validate([], [
    validDeposit({ id: 'cycle-a', status: 'Closed', parentInvestmentId: 'cycle-b' }),
    validDeposit({ id: 'cycle-b', status: 'Closed', parentInvestmentId: 'cycle-a' }),
  ])
  assert.ok(cycle.rowErrors.some((row) => row.messages.some((message) => message.includes('cycle'))))
})

test('backup preview shows source identity and restore requires confirmation for another portfolio', async () => {
  const foreignOwnerId = '65f000000000000000000099'
  const workbookBuffer = await buildBackupWorkbookBuffer({
    portfolioLabel: 'Another Owner',
    ownerUserId: foreignOwnerId,
    deposits: [{
      ...validDeposit().payload,
      ownerUserId: foreignOwnerId,
      allocations: [],
      cashSettlements: [],
    }],
    masterData: {
      owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
      institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
      instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
    },
    salarySavings: [],
  })

  const preview = await authenticatedRequest(
    'post',
    `/api/data-backup/preview?ownerUserId=${ownerUserId}`,
  )
    .set('Origin', 'https://app.example.test')
    .attach('file', workbookBuffer, 'backup.xlsx')
    .expect(200)
  assert.equal(preview.body.sourcePortfolioStatus, 'different')
  assert.equal(preview.body.sourcePortfolio.ownerUserId, foreignOwnerId)
  assert.equal(preview.body.destinationPortfolio.ownerUserId, ownerUserId)

  await authenticatedRequest(
    'post',
    `/api/data-backup/restore?ownerUserId=${ownerUserId}`,
  )
    .set('Origin', 'https://app.example.test')
    .attach('file', workbookBuffer, 'backup.xlsx')
    .expect(409)
})

test('backup restore aborts its transaction when a collection write fails', async () => {
  const originalStartSession = mongoose.startSession
  const originalDepositDeleteMany = Deposit.deleteMany
  const originalSalaryDeleteMany = SalarySaving.deleteMany
  const originalDepositInsertMany = Deposit.collection.insertMany
  const originalMasterFindOne = mongoose.model('MasterData').findOne
  let transactionActive = false
  let abortCount = 0
  let commitCount = 0
  let endCount = 0

  const restoreSession = {
    async startTransaction() { transactionActive = true },
    inTransaction() { return transactionActive },
    async abortTransaction() { abortCount += 1; transactionActive = false },
    async commitTransaction() { commitCount += 1; transactionActive = false },
    async endSession() { endCount += 1 },
  }
  mongoose.startSession = async () => restoreSession
  Deposit.deleteMany = async () => ({ deletedCount: 1 })
  SalarySaving.deleteMany = async () => ({ deletedCount: 1 })
  Deposit.collection.insertMany = async () => { throw new Error('forced insert failure') }
  mongoose.model('MasterData').findOne = () => ({
    session() { return this },
    lean: async () => ({
      owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
      institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
      instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
    }),
  })

  try {
    const workbookBuffer = await buildBackupWorkbookBuffer({
      portfolioLabel: 'Test Owner',
      ownerUserId,
      deposits: [{
        ...validDeposit().payload,
        ownerUserId,
        allocations: [],
        cashSettlements: [],
      }],
      masterData: {
        owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
        institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
        instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
      },
      salarySavings: [],
    })
    await authenticatedRequest(
      'post',
      `/api/data-backup/restore?ownerUserId=${ownerUserId}`,
    )
      .set('Origin', 'https://app.example.test')
      .attach('file', workbookBuffer, 'backup.xlsx')
      .expect(500)

    assert.equal(abortCount, 1)
    assert.equal(commitCount, 0)
    assert.equal(endCount, 1)
  } finally {
    mongoose.startSession = originalStartSession
    Deposit.deleteMany = originalDepositDeleteMany
    SalarySaving.deleteMany = originalSalaryDeleteMany
    Deposit.collection.insertMany = originalDepositInsertMany
    mongoose.model('MasterData').findOne = originalMasterFindOne
  }
})

test('backup restore converts investment and salary timestamps back to dates', async () => {
  const MasterData = mongoose.model('MasterData')
  const AuditLog = mongoose.model('YieldflowAuditLog')
  const originals = {
    startSession: mongoose.startSession,
    depositDeleteMany: Deposit.deleteMany,
    salaryDeleteMany: SalarySaving.deleteMany,
    depositInsertMany: Deposit.collection.insertMany,
    salaryInsertMany: SalarySaving.collection.insertMany,
    masterFindOne: MasterData.findOne,
    masterFindOneAndUpdate: MasterData.findOneAndUpdate,
    auditCreate: AuditLog.create,
  }
  let restoredInvestments = []
  let restoredSavings = []
  let transactionActive = false
  const session = {
    async startTransaction() { transactionActive = true },
    inTransaction() { return transactionActive },
    async abortTransaction() { transactionActive = false },
    async commitTransaction() { transactionActive = false },
    async endSession() {},
  }
  mongoose.startSession = async () => session
  Deposit.deleteMany = async () => ({ deletedCount: 0 })
  SalarySaving.deleteMany = async () => ({ deletedCount: 0 })
  Deposit.collection.insertMany = async (rows) => { restoredInvestments = rows }
  SalarySaving.collection.insertMany = async (rows) => { restoredSavings = rows }
  MasterData.findOne = () => ({
    session() { return this },
    lean: async () => ({
      owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
      institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
      instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
    }),
  })
  MasterData.findOneAndUpdate = async () => ({})
  AuditLog.create = async () => []

  try {
    const investmentCreatedAt = new Date('2026-01-02T03:04:05.000Z')
    const savingCreatedAt = new Date('2026-04-01T00:00:00.000Z')
    const workbookBuffer = await buildBackupWorkbookBuffer({
      portfolioLabel: 'Test Owner',
      ownerUserId,
      deposits: [{
        ...validDeposit().payload,
        ownerUserId,
        status: 'Closed',
        closureDate: '2026-10-01',
        maturityAfterTax: 1000,
        createdAt: investmentCreatedAt,
        updatedAt: investmentCreatedAt,
        allocations: [],
        cashSettlements: [],
      }, {
        ...validDeposit().payload,
        id: 'successor-1',
        parentInvestmentId: 'deposit-1',
        ownerUserId,
        status: 'Open',
        createdAt: investmentCreatedAt,
        updatedAt: investmentCreatedAt,
        allocations: [{ eventId: 'maturity:deposit-1', amount: 300 }],
        cashSettlements: [],
      }],
      masterData: {
        owners: [{ id: 'owner-1', name: 'Owner', aliases: [], taxSlabRate: 0 }],
        institutions: [{ id: 'bank-1', name: 'Bank', branches: [] }],
        instrumentTypes: [{ id: 'fd-1', name: 'FD' }],
      },
      salarySavings: [{
        ...salarySaving({
          investmentAllocations: [
            { id: 'old-link', investmentId: 'deposit-1', amount: 700 },
            { id: 'successor-link', investmentId: 'successor-1', amount: 300 },
          ],
        }),
        ownerUserId,
        createdAt: savingCreatedAt,
        updatedAt: savingCreatedAt,
      }],
    })
    await authenticatedRequest(
      'post',
      `/api/data-backup/restore?ownerUserId=${ownerUserId}`,
    )
      .set('Origin', 'https://app.example.test')
      .attach('file', workbookBuffer, 'backup.xlsx')
      .expect(200)

    assert.equal(restoredInvestments.length, 2)
    assert.ok(restoredInvestments[0].createdAt instanceof Date)
    assert.equal(restoredInvestments[0].createdAt.toISOString(), investmentCreatedAt.toISOString())
    assert.equal(restoredInvestments[1].parentInvestmentId, 'deposit-1')
    assert.ok(restoredSavings[0].createdAt instanceof Date)
    assert.equal(restoredSavings[0].createdAt.toISOString(), savingCreatedAt.toISOString())
  } finally {
    mongoose.startSession = originals.startSession
    Deposit.deleteMany = originals.depositDeleteMany
    SalarySaving.deleteMany = originals.salaryDeleteMany
    Deposit.collection.insertMany = originals.depositInsertMany
    SalarySaving.collection.insertMany = originals.salaryInsertMany
    MasterData.findOne = originals.masterFindOne
    MasterData.findOneAndUpdate = originals.masterFindOneAndUpdate
    AuditLog.create = originals.auditCreate
  }
})

test('salary savings API creates a valid record and returns normalized totals', async () => {
  const response = await authenticatedRequest('post', `/api/salary-savings?ownerUserId=${ownerUserId}`)
    .set('Origin', 'https://app.example.test')
    .send({
      salaryMonth: '2026-06',
      amount: 1000,
      unavailable: [{ amount: 100, reason: 'Expense' }],
      investmentAllocations: [{ investmentId: 'investment-1', amount: 600 }],
      notes: 'Monthly target',
    })
    .expect(201)

  assert.equal(response.body.salaryMonth, '2026-06')
  assert.equal(response.body.investedAmount, 600)
  assert.equal(response.body.unavailableAmount, 100)
  assert.equal(response.body.remainingAmount, 300)

  const list = await authenticatedRequest('get', `/api/salary-savings?ownerUserId=${ownerUserId}`).expect(200)
  assert.equal(list.body.length, 1)
  assert.equal(list.body[0].investmentAllocations[0].investmentLabel, 'Test Bank · A-1')
})

test('salary savings API rejects over-target and over-investment allocations', async () => {
  const overTarget = await authenticatedRequest('post', `/api/salary-savings?ownerUserId=${ownerUserId}`)
    .set('Origin', 'https://app.example.test')
    .send({ salaryMonth: '2026-07', amount: 500, investmentAllocations: [{ investmentId: 'investment-1', amount: 501 }] })
    .expect(400)
  assert.match(overTarget.body.message, /cannot exceed the monthly savings amount/)

  const overInvestment = await authenticatedRequest('post', `/api/salary-savings?ownerUserId=${ownerUserId}`)
    .set('Origin', 'https://app.example.test')
    .send({ salaryMonth: '2026-07', amount: 1500, investmentAllocations: [{ investmentId: 'investment-2', amount: 1100 }] })
    .expect(400)
  assert.match(overInvestment.body.message, /cannot exceed its investment amount/)
})

test('renewal atomically carries selected amounts from multiple salary months and keeps the remainder available', async () => {
  assert.equal(mongoose.connection.readyState, 0, 'salary renewal tests must not connect to MongoDB')

  const originals = {
    startSession: mongoose.startSession,
    depositFind: Deposit.find,
    depositFindOne: Deposit.findOne,
    depositFindOneAndUpdate: Deposit.findOneAndUpdate,
    depositCreate: Deposit.create,
    salaryFind: SalarySaving.find,
    salaryFindOneAndUpdate: SalarySaving.findOneAndUpdate,
  }
  const previousSavings = storedSalarySavings.splice(0)
  const parent = {
    id: 'investment-1',
    ownerUserId,
    srNo: 12,
    parentInvestmentId: 'trusted-parent',
    bankName: 'Test Bank',
    accountNumber: 'A-1',
    principalAmount: 1000,
    status: 'Open',
    isDeleted: false,
  }
  const sourceSavings = [
    {
      id: 'salary-source-1',
      ownerUserId,
      salaryMonth: '2026-04',
      amount: 800,
      unavailable: [{ id: 'unavailable-1', amount: 100, reason: 'Expense' }],
      investmentAllocations: [{ id: 'source-link-1', investmentId: parent.id, amount: 400 }],
    },
    {
      id: 'salary-source-2',
      ownerUserId,
      salaryMonth: '2026-05',
      amount: 700,
      unavailable: [],
      investmentAllocations: [{ id: 'source-link-2', investmentId: parent.id, amount: 300 }],
    },
  ]
  storedSalarySavings.push(...sourceSavings)
  let transactionCount = 0
  let parentState = parent

  mongoose.startSession = async () => ({
    withTransaction: async (operation) => {
      transactionCount += 1
      await operation()
    },
    endSession: async () => {},
  })
  Deposit.findOne = (query) => ({
    session() { return this },
    lean: async () => query.id === parent.id && query.ownerUserId === ownerUserId ? parentState : null,
  })
  Deposit.find = (query = {}) => ({
    session() { return this },
    lean: async () => [parentState, ...testInvestments.filter((item) => item.id !== parent.id)]
      .filter((investment) => !query.id?.$in || query.id.$in.includes(investment.id)),
  })
  Deposit.findOneAndUpdate = (query, update) => ({
    lean: async () => {
      if (query.id !== parent.id || query.status?.$ne !== 'Closed') return null
      parentState = { ...parentState, ...update }
      return parentState
    },
  })
  Deposit.create = async ([payload]) => {
    testInvestments.push(payload)
    return [{ toObject: () => payload }]
  }
  SalarySaving.find = (query = {}) => ({
    session() { return this },
    sort() { return this },
    lean: async () => storedSalarySavings.filter((saving) => !query.ownerUserId || saving.ownerUserId === query.ownerUserId),
  })
  SalarySaving.findOneAndUpdate = (query, update) => ({
    lean: async () => {
      const saving = storedSalarySavings.find((item) => item.id === query.id && item.ownerUserId === query.ownerUserId)
      if (!saving) return null
      saving.investmentAllocations.push(update.$push.investmentAllocations)
      return saving
    },
  })

  try {
    const response = await authenticatedRequest('post', `/api/deposits/${parent.id}/renew?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({
        closedInvestment: {
          id: parent.id,
          ownerUserId: 'untrusted-owner',
          parentInvestmentId: 'untrusted-parent',
          srNo: 99,
          status: 'Closed',
          principalAmount: 1000,
          investmentDate: '2026-01-01',
          maturityDate: '2027-01-01',
        },
        successorInvestment: {
          id: 'renewed-investment',
          ownerUserId: 'untrusted-owner',
          parentInvestmentId: 'untrusted-parent',
          status: 'Open',
          principalAmount: 500,
          investmentDate: '2027-01-01',
          maturityDate: '2028-01-01',
        },
        salaryAllocations: [
          { salarySavingId: sourceSavings[0].id, amount: 250 },
          { salarySavingId: sourceSavings[1].id, amount: 100 },
        ],
      })
      .expect(201)

    assert.equal(transactionCount, 1)
    assert.equal(response.body.parent.status, 'Closed')
    assert.equal(response.body.parent.ownerUserId, ownerUserId)
    assert.equal(response.body.parent.parentInvestmentId, parent.parentInvestmentId)
    assert.equal(response.body.parent.srNo, parent.srNo)
    assert.equal(response.body.successor.parentInvestmentId, parent.id)
    assert.equal(response.body.successor.ownerUserId, ownerUserId)
    assert.deepEqual(sourceSavings.map((saving) => saving.investmentAllocations.at(-1)), [
      { id: sourceSavings[0].investmentAllocations.at(-1).id, investmentId: 'renewed-investment', amount: 250 },
      { id: sourceSavings[1].investmentAllocations.at(-1).id, investmentId: 'renewed-investment', amount: 100 },
    ])

    const salaryResponse = await authenticatedRequest('get', `/api/salary-savings?ownerUserId=${ownerUserId}`)
      .expect(200)
    const firstSalaryView = salaryResponse.body.find((saving) => saving.id === sourceSavings[0].id)
    assert.equal(firstSalaryView.investedAmount, 250)
    assert.equal(firstSalaryView.historicalAmount, 400)
    assert.equal(firstSalaryView.remainingAmount, 450)
    assert.equal(firstSalaryView.investmentAllocations.find((link) => link.investmentId === parent.id).isHistorical, true)
    assert.equal(firstSalaryView.investmentAllocations.find((link) => link.investmentId === 'renewed-investment').isHistorical, false)

    const normalizedSources = sourceSavings.map((saving) => {
      const investments = [
        { id: parent.id, status: 'Closed' },
        { id: 'renewed-investment', status: 'Open' },
      ]
      return summarizeSavings([{
        ...saving,
        investmentAllocations: saving.investmentAllocations.map((link) => ({
          ...link,
          isHistorical: link.investmentId === parent.id,
        })),
      }], investments)
    })
    assert.equal(normalizedSources[0].invested, 250)
    assert.equal(normalizedSources[0].remaining, 450)
    assert.equal(normalizedSources[1].invested, 100)
    assert.equal(normalizedSources[1].remaining, 600)
  } finally {
    mongoose.startSession = originals.startSession
    Deposit.find = originals.depositFind
    Deposit.findOne = originals.depositFindOne
    Deposit.findOneAndUpdate = originals.depositFindOneAndUpdate
    Deposit.create = originals.depositCreate
    SalarySaving.find = originals.salaryFind
    SalarySaving.findOneAndUpdate = originals.salaryFindOneAndUpdate
    storedSalarySavings.splice(0, storedSalarySavings.length, ...previousSavings)
    testInvestments.splice(testInvestments.findIndex((item) => item.id === 'renewed-investment'), 1)
  }
})

test('renewal rejects incomplete parent and successor financial records', async () => {
  const validBody = {
    closedInvestment: {
      id: 'investment-1',
      status: 'Closed',
      principalAmount: 1000,
      investmentDate: '2026-01-01',
      maturityDate: '2027-01-01',
    },
    successorInvestment: {
      id: 'renewal-incomplete',
      status: 'Open',
      principalAmount: 500,
      investmentDate: '2027-01-01',
      maturityDate: '2028-01-01',
    },
  }
  const missingFields = [
    ['closedInvestment', 'principalAmount'],
    ['closedInvestment', 'investmentDate'],
    ['closedInvestment', 'maturityDate'],
    ['successorInvestment', 'principalAmount'],
    ['successorInvestment', 'investmentDate'],
    ['successorInvestment', 'maturityDate'],
  ]

  for (const [investmentKey, field] of missingFields) {
    const body = {
      ...validBody,
      [investmentKey]: { ...validBody[investmentKey] },
    }
    delete body[investmentKey][field]

    const response = await authenticatedRequest(
      'post',
      `/api/deposits/investment-1/renew?ownerUserId=${ownerUserId}`,
    )
      .set('Origin', 'https://app.example.test')
      .send(body)
      .expect(400)

    assert.ok(response.body.issues.some((issue) => issue.path === `${investmentKey}.${field}`))
  }
})

test('renewal rejects salary assignments above successor principal and parent attribution', async () => {
  assert.equal(mongoose.connection.readyState, 0, 'salary renewal tests must not connect to MongoDB')
  const previousSavings = storedSalarySavings.splice(0)
  storedSalarySavings.push({
    id: 'renewal-source',
    ownerUserId,
    salaryMonth: '2026-06',
    amount: 1000,
    unavailable: [],
    investmentAllocations: [{ id: 'renewal-source-link', investmentId: 'investment-1', amount: 500 }],
  })
  try {
    const overPrincipal = await authenticatedRequest('post', `/api/deposits/investment-1/renew?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({
        closedInvestment: {
          id: 'investment-1',
          status: 'Closed',
          principalAmount: 1000,
          investmentDate: '2026-01-01',
          maturityDate: '2027-01-01',
        },
        successorInvestment: {
          id: 'renewal-rejected',
          status: 'Open',
          principalAmount: 200,
          investmentDate: '2027-01-01',
          maturityDate: '2028-01-01',
        },
        salaryAllocations: [{ salarySavingId: 'renewal-source', amount: 300 }],
      })
      .expect(400)
    assert.match(overPrincipal.body.message, /cannot exceed its principal/)

    const overParentAttribution = await authenticatedRequest('post', `/api/deposits/investment-1/renew?ownerUserId=${ownerUserId}`)
      .set('Origin', 'https://app.example.test')
      .send({
        closedInvestment: {
          id: 'investment-1',
          status: 'Closed',
          principalAmount: 1000,
          investmentDate: '2026-01-01',
          maturityDate: '2027-01-01',
        },
        successorInvestment: {
          id: 'renewal-rejected',
          status: 'Open',
          principalAmount: 600,
          investmentDate: '2027-01-01',
          maturityDate: '2028-01-01',
        },
        salaryAllocations: [{ salarySavingId: 'renewal-source', amount: 600 }],
      })
      .expect(400)
    assert.match(overParentAttribution.body.message, /cannot exceed its amount linked to the parent/)
  } finally {
    storedSalarySavings.splice(0, storedSalarySavings.length, ...previousSavings)
  }
})

test('linked investments cannot be archived or permanently deleted', async () => {
  await authenticatedRequest('post', `/api/deposits/investment-1/archive?ownerUserId=${ownerUserId}`)
    .set('Origin', 'https://app.example.test')
    .expect(409)

  currentUserRole = 'admin'
  await authenticatedRequest('delete', `/api/deposits/investment-1?ownerUserId=${ownerUserId}`)
    .set('Origin', 'https://app.example.test')
    .expect(409)
  currentUserRole = 'user'
})

test('unexpected salary persistence failures use the common 500 error handler', async (t) => {
  const originals = {
    create: SalarySaving.create,
    findOne: SalarySaving.findOne,
    findOneAndUpdate: SalarySaving.findOneAndUpdate,
  }

  try {
    await t.test('create failure', async () => {
      SalarySaving.create = async () => { throw new Error('database connection details must not leak') }
      const response = await authenticatedRequest('post', `/api/salary-savings?ownerUserId=${ownerUserId}`)
        .set('Origin', 'https://app.example.test')
        .send({ salaryMonth: '2026-08', amount: 1000 })
        .expect(500)
      assert.equal(response.body.message, 'Unexpected server error')
      assert.ok(response.body.requestId)
      assert.doesNotMatch(JSON.stringify(response.body), /database connection details/)
    })

    await t.test('update failure', async () => {
      SalarySaving.findOne = () => ({
        lean: async () => ({
          id: 'salary-update-failure',
          ownerUserId,
          salaryMonth: '2026-07',
          amount: 1000,
          unavailable: [],
          investmentAllocations: [],
        }),
      })
      SalarySaving.findOneAndUpdate = () => {
        throw new Error('database connection details must not leak')
      }
      const response = await authenticatedRequest('put', `/api/salary-savings/salary-update-failure?ownerUserId=${ownerUserId}`)
        .set('Origin', 'https://app.example.test')
        .send({ salaryMonth: '2026-07', amount: 1000 })
        .expect(500)
      assert.equal(response.body.message, 'Unexpected server error')
      assert.ok(response.body.requestId)
      assert.doesNotMatch(JSON.stringify(response.body), /database connection details/)
    })
  } finally {
    SalarySaving.create = originals.create
    SalarySaving.findOne = originals.findOne
    SalarySaving.findOneAndUpdate = originals.findOneAndUpdate
  }
})

test('workbook parser honours configured upload limits consistently', () => {
  const makeZipLikeBuffer = (size) => {
    const buffer = Buffer.alloc(size)
    buffer.writeUInt32LE(0x04034b50, 0)
    buffer.writeUInt32LE(0x06054b50, size - 22)
    return buffer
  }
  const configuredLimit = 6 * 1024 * 1024
  const services = createWorkbookServices({ UPLOAD_MAX_BYTES: configuredLimit })
  const overDefaultButWithinConfiguredLimit = makeZipLikeBuffer(5 * 1024 * 1024 + 1)

  assert.doesNotThrow(() => services.validateWorkbookBuffer(overDefaultButWithinConfiguredLimit))
  assert.throws(
    () => createWorkbookServices({ UPLOAD_MAX_BYTES: 5 * 1024 * 1024 })
      .validateWorkbookBuffer(overDefaultButWithinConfiguredLimit),
    /configured upload limit/,
  )
})
