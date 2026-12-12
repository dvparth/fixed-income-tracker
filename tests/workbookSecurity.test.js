import assert from 'node:assert/strict'
import test from 'node:test'
import ExcelJS from 'exceljs'

process.env.NODE_ENV = 'production'
process.env.SERVER_DISABLE_START = 'true'
process.env.SERVER_MONGO_URI = 'mongodb://127.0.0.1:1/YieldFlowWorkbookSecurity'
process.env.SERVER_GOOGLE_CLIENT_ID = 'workbook-security.apps.example.test'
process.env.SERVER_SESSION_SECRET = 'workbook-security-session-secret-at-least-32-characters'
process.env.SERVER_ALLOWED_ORIGINS = 'https://workbook-security.example.test'

const { parseImportWorkbook } = await import('../server/index.js')

const buildValidWorkbook = async () => {
  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('Investments')
  worksheet.addRow(['Investment ID', 'Principal'])
  worksheet.addRow(['FD-1', 10000])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

test('workbook parser accepts a normal XLSX archive', async () => {
  const result = await parseImportWorkbook(await buildValidWorkbook())
  assert.equal(result.worksheet.name, 'Investments')
  assert.equal(result.rows.length, 1)
})

test('workbook parser rejects malformed ZIP metadata', async () => {
  const buffer = await buildValidWorkbook()
  buffer.writeUInt32LE(0, buffer.length - 22)
  await assert.rejects(
    () => parseImportWorkbook(buffer),
    /malformed|valid Excel workbook|safely/,
  )
})

test('workbook parser rejects excessive declared ZIP entry count', async () => {
  const buffer = await buildValidWorkbook()
  const eocdOffset = buffer.lastIndexOf(Buffer.from('504b0506', 'hex'))
  buffer.writeUInt16LE(2001, eocdOffset + 10)
  await assert.rejects(
    () => parseImportWorkbook(buffer),
    /too many archive entries/,
  )
})
