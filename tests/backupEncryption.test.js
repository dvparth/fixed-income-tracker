import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createBackupEncryptionService,
  isEncryptedBackupBuffer,
} from '../server/services/backupEncryption.js'

const MASTER_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
const records = new Map()
const BackupEncryptionKey = {
  findOne: ({ ownerUserId }) => ({
    lean: async () => records.get(ownerUserId) || null,
  }),
  create: async (record) => {
    if (records.has(record.ownerUserId)) {
      const error = new Error('duplicate key')
      error.code = 11000
      throw error
    }
    records.set(record.ownerUserId, structuredClone(record))
    return record
  },
}

const service = createBackupEncryptionService({
  BackupEncryptionKey,
  getMasterKey: () => MASTER_KEY,
})

test('creates one wrapped data key per user and encrypts/decrypts backup bytes', async () => {
  records.clear()
  const workbook = Buffer.from('synthetic-xlsx-workbook-bytes')
  const encrypted = await service.encryptBackupBuffer(workbook, 'owner-a')
  assert.equal(isEncryptedBackupBuffer(encrypted), true)
  assert.equal(records.size, 1)

  const stored = records.get('owner-a')
  assert.equal(stored.algorithm, 'aes-256-gcm')
  assert.equal(stored.keyVersion, 1)
  assert.ok(stored.encryptedKey)
  assert.ok(stored.iv)
  assert.ok(stored.authTag)

  const decrypted = await service.decryptBackupBuffer(encrypted, 'owner-a')
  assert.deepEqual(decrypted.workbookBuffer, workbook)
  assert.equal(decrypted.sourceOwnerUserId, 'owner-a')

  await service.encryptBackupBuffer(workbook, 'owner-a')
  assert.equal(records.size, 1, 'repeated backups must reuse the existing user data key')
})

test('uses a different data key for each user and blocks cross-owner restore by default', async () => {
  records.clear()
  const workbook = Buffer.from('owner-specific-backup')
  const encrypted = await service.encryptBackupBuffer(workbook, 'owner-a')
  await service.encryptBackupBuffer(workbook, 'owner-b')
  const ownerAKey = await service.getUserDataKey('owner-a')
  const ownerBKey = await service.getUserDataKey('owner-b')
  assert.notDeepEqual(ownerAKey, ownerBKey)
  assert.equal(records.size, 2)

  await assert.rejects(
    service.decryptBackupBuffer(encrypted, 'owner-b'),
    (error) => error.statusCode === 403,
  )
  const adminRestore = await service.decryptBackupBuffer(encrypted, 'owner-b', {
    allowForeignOwner: true,
  })
  assert.deepEqual(adminRestore.workbookBuffer, workbook)
  assert.equal(adminRestore.sourceOwnerUserId, 'owner-a')
})

test('handles simultaneous first backups for the same user without splitting keys', async () => {
  records.clear()
  const [first, second] = await Promise.all([
    service.encryptBackupBuffer(Buffer.from('first workbook'), 'owner-race'),
    service.encryptBackupBuffer(Buffer.from('second workbook'), 'owner-race'),
  ])
  assert.equal(records.size, 1)
  assert.deepEqual(
    (await service.decryptBackupBuffer(first, 'owner-race')).workbookBuffer,
    Buffer.from('first workbook'),
  )
  assert.deepEqual(
    (await service.decryptBackupBuffer(second, 'owner-race')).workbookBuffer,
    Buffer.from('second workbook'),
  )
})

test('rejects tampered, truncated, and unsupported encrypted backup files', async () => {
  records.clear()
  const encrypted = await service.encryptBackupBuffer(Buffer.from('workbook'), 'owner-a')

  const tampered = Buffer.from(encrypted)
  tampered[tampered.length - 1] ^= 0xff
  await assert.rejects(service.decryptBackupBuffer(tampered, 'owner-a'))

  await assert.rejects(
    service.decryptBackupBuffer(encrypted.subarray(0, 20), 'owner-a'),
    /incomplete|malformed/,
  )

  const unsupported = Buffer.from(encrypted)
  unsupported[8] = 99
  await assert.rejects(
    service.decryptBackupBuffer(unsupported, 'owner-a'),
    /version is not supported/,
  )
})

test('does not silently generate a replacement key when an old backup key is missing', async () => {
  records.clear()
  const encrypted = await service.encryptBackupBuffer(Buffer.from('old backup'), 'owner-lost-key')
  records.delete('owner-lost-key')
  await assert.rejects(
    service.decryptBackupBuffer(encrypted, 'owner-lost-key'),
    /encryption key required to restore.*unavailable/i,
  )
  assert.equal(records.has('owner-lost-key'), false)
})

test('rejects missing or invalid Render master key configuration', async () => {
  const invalidService = createBackupEncryptionService({
    BackupEncryptionKey,
    getMasterKey: () => 'not-a-valid-32-byte-base64-key',
  })
  await assert.rejects(
    invalidService.encryptBackupBuffer(Buffer.from('workbook'), 'owner-a'),
    /SERVER_BACKUP_MASTER_KEY/,
  )
})
