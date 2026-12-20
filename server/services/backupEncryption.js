import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const BACKUP_MAGIC = Buffer.from('YFLOWBK1', 'ascii')
const BACKUP_FORMAT_VERSION = 1
const AES_ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16
const KEY_BYTES = 32
const KEY_WRAP_AAD_PREFIX = 'yieldflow:user-backup-key:v1:'
const BACKUP_AAD_PREFIX = 'yieldflow:encrypted-backup:v1:'

const decodeMasterKey = (value) => {
  const encoded = String(value || '').trim()
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== KEY_BYTES || key.toString('base64') !== encoded) {
    const error = new Error('SERVER_BACKUP_MASTER_KEY must be a base64-encoded 32-byte key.')
    error.statusCode = 500
    throw error
  }
  return key
}

const encryptGcm = ({ key, plaintext, additionalData }) => {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(AES_ALGORITHM, key, iv)
  cipher.setAAD(Buffer.from(additionalData, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return {
    ciphertext,
    iv,
    authTag: cipher.getAuthTag(),
  }
}

const decryptGcm = ({ key, ciphertext, iv, authTag, additionalData }) => {
  const decipher = createDecipheriv(AES_ALGORITHM, key, iv)
  decipher.setAAD(Buffer.from(additionalData, 'utf8'))
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

export const isEncryptedBackupBuffer = (buffer) =>
  Buffer.isBuffer(buffer) &&
  buffer.length >= BACKUP_MAGIC.length &&
  buffer.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)

export const createBackupEncryptionService = ({
  BackupEncryptionKey,
  getMasterKey = () => process.env.SERVER_BACKUP_MASTER_KEY,
}) => {
  const getUserDataKey = async (ownerUserId) => {
    const ownerId = String(ownerUserId || '').trim()
    if (!ownerId) throw new Error('A portfolio owner is required for backup encryption.')

    const masterKey = decodeMasterKey(getMasterKey())
    let existing
    try {
      existing = await BackupEncryptionKey.findOne({ ownerUserId: ownerId }).lean()
    } catch (error) {
      error.statusCode = 500
      throw error
    }
    if (existing) {
      if (existing.algorithm !== AES_ALGORITHM || existing.keyVersion !== 1) {
        const error = new Error('The stored backup encryption key uses an unsupported format.')
        error.statusCode = 500
        throw error
      }
      try {
        return decryptGcm({
          key: masterKey,
          ciphertext: Buffer.from(existing.encryptedKey, 'base64'),
          iv: Buffer.from(existing.iv, 'base64'),
          authTag: Buffer.from(existing.authTag, 'base64'),
          additionalData: `${KEY_WRAP_AAD_PREFIX}${ownerId}`,
        })
      } catch (error) {
        error.statusCode = 500
        throw error
      }
    }

    const dataKey = randomBytes(KEY_BYTES)
    const wrapped = encryptGcm({
      key: masterKey,
      plaintext: dataKey,
      additionalData: `${KEY_WRAP_AAD_PREFIX}${ownerId}`,
    })
    try {
      await BackupEncryptionKey.create({
        ownerUserId: ownerId,
        algorithm: AES_ALGORITHM,
        keyVersion: 1,
        encryptedKey: wrapped.ciphertext.toString('base64'),
        iv: wrapped.iv.toString('base64'),
        authTag: wrapped.authTag.toString('base64'),
      })
      return dataKey
    } catch (error) {
      // Concurrent first-time requests may race on the unique owner index.
      if (error?.code !== 11000) {
        error.statusCode = 500
        throw error
      }
      let racedRecord
      try {
        racedRecord = await BackupEncryptionKey.findOne({ ownerUserId: ownerId }).lean()
      } catch (lookupError) {
        lookupError.statusCode = 500
        throw lookupError
      }
      if (!racedRecord) {
        error.statusCode = 500
        throw error
      }
      try {
        return decryptGcm({
          key: masterKey,
          ciphertext: Buffer.from(racedRecord.encryptedKey, 'base64'),
          iv: Buffer.from(racedRecord.iv, 'base64'),
          authTag: Buffer.from(racedRecord.authTag, 'base64'),
          additionalData: `${KEY_WRAP_AAD_PREFIX}${ownerId}`,
        })
      } catch (unwrapError) {
        unwrapError.statusCode = 500
        throw unwrapError
      }
    }
  }

  const getExistingUserDataKey = async (ownerUserId) => {
    const ownerId = String(ownerUserId || '').trim()
    if (!ownerId) throw new Error('The encrypted backup does not identify its original owner.')
    const masterKey = decodeMasterKey(getMasterKey())
    let existing
    try {
      existing = await BackupEncryptionKey.findOne({ ownerUserId: ownerId }).lean()
    } catch (error) {
      error.statusCode = 500
      throw error
    }
    if (!existing) {
      const error = new Error('The encryption key required to restore this backup is unavailable.')
      error.statusCode = 500
      throw error
    }
    if (existing.algorithm !== AES_ALGORITHM || existing.keyVersion !== 1) {
      const error = new Error('The stored backup encryption key uses an unsupported format.')
      error.statusCode = 500
      throw error
    }
    try {
      return decryptGcm({
        key: masterKey,
        ciphertext: Buffer.from(existing.encryptedKey, 'base64'),
        iv: Buffer.from(existing.iv, 'base64'),
        authTag: Buffer.from(existing.authTag, 'base64'),
        additionalData: `${KEY_WRAP_AAD_PREFIX}${ownerId}`,
      })
    } catch (error) {
      error.statusCode = 500
      throw error
    }
  }

  const encryptBackupBuffer = async (workbookBuffer, ownerUserId) => {
    if (!Buffer.isBuffer(workbookBuffer) || workbookBuffer.length === 0) {
      throw new Error('A non-empty backup workbook is required.')
    }
    const ownerId = String(ownerUserId || '').trim()
    const ownerBytes = Buffer.from(ownerId, 'utf8')
    if (!ownerId || ownerBytes.length > 512) {
      throw new Error('The portfolio owner identifier is invalid for backup encryption.')
    }

    const dataKey = await getUserDataKey(ownerId)
    const encrypted = encryptGcm({
      key: dataKey,
      plaintext: workbookBuffer,
      additionalData: `${BACKUP_AAD_PREFIX}${ownerId}`,
    })
    const header = Buffer.alloc(BACKUP_MAGIC.length + 1 + 2 + ownerBytes.length + IV_BYTES + AUTH_TAG_BYTES)
    let offset = 0
    BACKUP_MAGIC.copy(header, offset)
    offset += BACKUP_MAGIC.length
    header.writeUInt8(BACKUP_FORMAT_VERSION, offset)
    offset += 1
    header.writeUInt16BE(ownerBytes.length, offset)
    offset += 2
    ownerBytes.copy(header, offset)
    offset += ownerBytes.length
    encrypted.iv.copy(header, offset)
    offset += IV_BYTES
    encrypted.authTag.copy(header, offset)
    return Buffer.concat([header, encrypted.ciphertext])
  }

  const decryptBackupBuffer = async (encryptedBuffer, destinationOwnerUserId, { allowForeignOwner = false } = {}) => {
    if (!isEncryptedBackupBuffer(encryptedBuffer)) {
      throw new Error('The selected file is not a YieldFlow encrypted backup.')
    }
    const minimumLength = BACKUP_MAGIC.length + 1 + 2 + 1 + IV_BYTES + AUTH_TAG_BYTES + 1
    if (encryptedBuffer.length < minimumLength) {
      throw new Error('The encrypted backup file is incomplete.')
    }

    let offset = BACKUP_MAGIC.length
    const version = encryptedBuffer.readUInt8(offset)
    offset += 1
    if (version !== BACKUP_FORMAT_VERSION) {
      throw new Error('This encrypted backup version is not supported by this YieldFlow release.')
    }
    const ownerLength = encryptedBuffer.readUInt16BE(offset)
    offset += 2
    if (ownerLength < 1 || ownerLength > 512 || offset + ownerLength + IV_BYTES + AUTH_TAG_BYTES >= encryptedBuffer.length) {
      throw new Error('The encrypted backup header is malformed.')
    }
    const sourceOwnerUserId = encryptedBuffer.subarray(offset, offset + ownerLength).toString('utf8')
    offset += ownerLength
    const destinationOwnerId = String(destinationOwnerUserId || '').trim()
    if (!allowForeignOwner && sourceOwnerUserId !== destinationOwnerId) {
      const error = new Error('This encrypted backup belongs to a different portfolio owner.')
      error.statusCode = 403
      throw error
    }

    const iv = encryptedBuffer.subarray(offset, offset + IV_BYTES)
    offset += IV_BYTES
    const authTag = encryptedBuffer.subarray(offset, offset + AUTH_TAG_BYTES)
    offset += AUTH_TAG_BYTES
    const ciphertext = encryptedBuffer.subarray(offset)
    const dataKey = await getExistingUserDataKey(sourceOwnerUserId)
    let workbookBuffer
    try {
      workbookBuffer = decryptGcm({
        key: dataKey,
        ciphertext,
        iv,
        authTag,
        additionalData: `${BACKUP_AAD_PREFIX}${sourceOwnerUserId}`,
      })
    } catch {
      const error = new Error('The encrypted backup failed authentication and may be damaged or tampered with.')
      error.statusCode = 400
      throw error
    }
    return { workbookBuffer, sourceOwnerUserId }
  }

  return {
    decryptBackupBuffer,
    encryptBackupBuffer,
    getUserDataKey,
    isEncryptedBackupBuffer,
  }
}
