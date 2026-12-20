export const registerBackupRoutes = (app, dependencies) => {
  const {
    Deposit,
    MasterData,
    SalarySaving,
    backupRestoreRateLimiter,
    buildBackupFilename,
    buildBackupWorkbookBuffer,
    getBackupSourceStatus,
    decryptBackupBuffer,
    encryptBackupBuffer,
    isEncryptedBackupBuffer,
    getMasterData,
    importRateLimiter,
    importUpload,
    lockPortfolioForMutation,
    mongoose,
    normalizeDepositDoc,
    normalizeMasterData,
    ownerScopedQuerySchema,
    parseBackupWorkbook,
    requireAuth,
    requirePortfolioWriteAccess,
    resolvePortfolioContext,
    sanitizeRestoredDepositPayload,
    validateBackupSnapshot,
    validateRequest,
    writeAdminAuditLog
  } = dependencies

  const decodeUploadedBackup = async (request) => {
    const encrypted = isEncryptedBackupBuffer(request.file.buffer)
    const filename = String(request.file.originalname || '').toLowerCase()
    if (filename.endsWith('.yfb') && !encrypted) {
      throw new Error('The encrypted backup file is invalid or incomplete.')
    }
    if (!encrypted) {
      return { workbookBuffer: request.file.buffer, sourceOwnerUserId: null }
    }
    return decryptBackupBuffer(
      request.file.buffer,
      request.portfolioContext.ownerUserId,
      { allowForeignOwner: request.sessionUser.systemRole === 'admin' },
    )
  }

  const validateEncryptedSourceIdentity = (decoded, parsed) => {
    const workbookOwnerId = String(parsed.sourcePortfolio?.ownerUserId || '').trim()
    if (decoded.sourceOwnerUserId && workbookOwnerId && decoded.sourceOwnerUserId !== workbookOwnerId) {
      throw new Error('The encrypted backup header does not match its workbook portfolio identity.')
    }
  }

  app.get(
    '/api/data-backup/export',
    requireAuth,
    validateRequest(ownerScopedQuerySchema, 'query'),
    resolvePortfolioContext,
    requirePortfolioWriteAccess,
    async (request, response) => {
      const [deposits, masterData, salarySavings] = await Promise.all([
        Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean(),
        getMasterData(request.portfolioContext.ownerUserId, { createIfMissing: true }),
        SalarySaving.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean(),
      ])

      const workbookBuffer = await buildBackupWorkbookBuffer({
        portfolioLabel: request.portfolioContext.ownerDisplayName || 'portfolio',
        ownerUserId: request.portfolioContext.ownerUserId,
        deposits,
        masterData,
        salarySavings,
      })

      const encryptedBuffer = await encryptBackupBuffer(
        workbookBuffer,
        request.portfolioContext.ownerUserId,
      )
      const filename = buildBackupFilename(
        request.portfolioContext.ownerDisplayName || 'portfolio',
      ).replace(/\\.xlsx$/i, '.yfb')
      response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
      response.setHeader('Content-Type', 'application/vnd.yieldflow.encrypted-backup')
      response.setHeader('Cache-Control', 'no-store')
      response.send(encryptedBuffer)
    },
  )

  app.post(
    '/api/data-backup/preview',
    importRateLimiter,
    requireAuth,
    validateRequest(ownerScopedQuerySchema, 'query'),
    resolvePortfolioContext,
    requirePortfolioWriteAccess,
    importUpload.single('file'),
    async (request, response) => {
      if (!request.file) {
        response.status(400).json({ message: 'Choose a backup file first.' })
        return
      }

      const isEncrypted = isEncryptedBackupBuffer(request.file.buffer)
      const filename = String(request.file.originalname || '').toLowerCase()
      if (!filename.endsWith('.xlsx') && !filename.endsWith('.yfb')) {
        response.status(400).json({ message: 'Choose a .yfb encrypted YieldFlow backup or a legacy .xlsx backup.' })
        return
      }
      if (filename.endsWith('.yfb') !== isEncrypted) {
        response.status(400).json({ message: 'The selected backup file format is invalid.' })
        return
      }
      if (
        !isEncrypted &&
        request.file.mimetype &&
        !['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip'].includes(request.file.mimetype)
      ) {
        response.status(400).json({ message: 'Invalid workbook content type.' })
        return
      }

      try {
        const decoded = await decodeUploadedBackup(request)
        const parsed = await parseBackupWorkbook(decoded.workbookBuffer)
        validateEncryptedSourceIdentity(decoded, parsed)
        const existingSalarySavings = parsed.salarySavingsSheetPresent
          ? []
          : await SalarySaving.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean()
        const validation = validateBackupSnapshot({
          ...parsed,
          existingSalarySavings,
          authenticatedOwnerUserId: request.portfolioContext.ownerUserId,
        })
        const destinationPortfolio = {
          label: request.portfolioContext.ownerDisplayName || 'portfolio',
          ownerUserId: request.portfolioContext.ownerUserId,
        }
        response.json({
          fileName: request.file.originalname,
          destinationPortfolio,
          sourcePortfolioStatus: getBackupSourceStatus(
            validation.sourcePortfolio,
            destinationPortfolio.ownerUserId,
          ),
          ...validation,
        })
      } catch (error) {
        response.status(error.statusCode || 400).json({
          message: error.statusCode === 403
            ? error.message
            : 'The backup file could not be decrypted or parsed safely.',
        })
      }
    },
  )

  app.post(
    '/api/data-backup/restore',
    backupRestoreRateLimiter,
    requireAuth,
    validateRequest(ownerScopedQuerySchema, 'query'),
    resolvePortfolioContext,
    requirePortfolioWriteAccess,
    importUpload.single('file'),
    async (request, response) => {
      if (!request.file) {
        response.status(400).json({ message: 'Choose a backup file first.' })
        return
      }

      const isEncrypted = isEncryptedBackupBuffer(request.file.buffer)
      const filename = String(request.file.originalname || '').toLowerCase()
      if (!filename.endsWith('.xlsx') && !filename.endsWith('.yfb')) {
        response.status(400).json({ message: 'Choose a .yfb encrypted YieldFlow backup or a legacy .xlsx backup.' })
        return
      }
      if (filename.endsWith('.yfb') !== isEncrypted) {
        response.status(400).json({ message: 'The selected backup file format is invalid.' })
        return
      }
      if (
        !isEncrypted &&
        request.file.mimetype &&
        !['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip'].includes(request.file.mimetype)
      ) {
        response.status(400).json({ message: 'Invalid workbook content type.' })
        return
      }

      let validation
      let existingSalarySavings
      try {
        const decoded = await decodeUploadedBackup(request)
        const parsed = await parseBackupWorkbook(decoded.workbookBuffer)
        validateEncryptedSourceIdentity(decoded, parsed)
        existingSalarySavings = await SalarySaving.find({
          ownerUserId: request.portfolioContext.ownerUserId,
        }).lean()
        validation = validateBackupSnapshot({
          ...parsed,
          existingSalarySavings: parsed.salarySavingsSheetPresent ? [] : existingSalarySavings,
          authenticatedOwnerUserId: request.portfolioContext.ownerUserId,
        })
      } catch (error) {
        response.status(error.statusCode || 400).json({
          message: error.statusCode === 403
            ? error.message
            : 'The backup file could not be decrypted or parsed safely.',
        })
        return
      }

      const sourcePortfolioStatus = getBackupSourceStatus(
        validation.sourcePortfolio,
        request.portfolioContext.ownerUserId,
      )
      if (sourcePortfolioStatus !== 'match' && request.body.confirmSourceIdentity !== 'true') {
        response.status(409).json({
          message: 'Confirm that you intend to restore this backup into a different or unidentified portfolio.',
          sourcePortfolio: validation.sourcePortfolio,
          sourcePortfolioStatus,
        })
        return
      }

      if (validation.hasErrors) {
        response.status(400).json({
          message: 'Backup file has validation issues. Review the preview before restoring.',
          ...validation,
        })
        return
      }

      const currentState = await Promise.all([
        Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean(),
        getMasterData(request.portfolioContext.ownerUserId, { createIfMissing: true }),
      ])

      const previousDeposits = currentState[0].map(normalizeDepositDoc)
      const previousMasterData = normalizeMasterData(currentState[1])
      const session = await mongoose.startSession()

      try {
        await session.startTransaction()
        await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)

        await Deposit.deleteMany({ ownerUserId: request.portfolioContext.ownerUserId }, { session })
        await SalarySaving.deleteMany({ ownerUserId: request.portfolioContext.ownerUserId }, { session })

        const restoredDeposits = validation.snapshot.deposits.map((deposit) => {
          const snapshot = sanitizeRestoredDepositPayload(deposit)
          if (snapshot.createdAt) snapshot.createdAt = new Date(snapshot.createdAt)
          if (snapshot.updatedAt) snapshot.updatedAt = new Date(snapshot.updatedAt)

          return {
            ...snapshot,
            ownerUserId: request.portfolioContext.ownerUserId,
            createdByUserId: request.sessionUser.id,
            updatedByUserId: request.sessionUser.id,
          }
        })

        if (restoredDeposits.length > 0) {
          await Deposit.collection.insertMany(restoredDeposits, { session })
        }
        const restoredSalarySavings = (validation.snapshot.salarySavings || []).map((saving) => {
          const snapshot = { ...saving }
          delete snapshot._id
          delete snapshot.__v
          if (snapshot.createdAt) snapshot.createdAt = new Date(snapshot.createdAt)
          if (snapshot.updatedAt) snapshot.updatedAt = new Date(snapshot.updatedAt)
          return {
            ...snapshot,
            ownerUserId: request.portfolioContext.ownerUserId,
            createdByUserId: request.sessionUser.id,
            updatedByUserId: request.sessionUser.id,
          }
        })
        if (restoredSalarySavings.length > 0) {
          await SalarySaving.collection.insertMany(restoredSalarySavings, { session })
        }

        await MasterData.findOneAndUpdate(
          { ownerUserId: request.portfolioContext.ownerUserId },
          {
            ownerUserId: request.portfolioContext.ownerUserId,
            ...validation.snapshot.masterData,
          },
          {
            session,
            returnDocument: 'after',
            upsert: true,
            setDefaultsOnInsert: true,
          },
        )

        await writeAdminAuditLog({
          actor: request.sessionUser,
          action: 'admin.backup.restore',
          targetType: 'portfolioBackup',
          targetRecordId: request.portfolioContext.ownerUserId,
          targetOwnerUserId: request.portfolioContext.ownerUserId,
          before: {
            depositCount: previousDeposits.length,
            salarySavingsCount: existingSalarySavings.length,
            masterData: previousMasterData,
          },
          after: {
            depositCount: restoredDeposits.length,
            salarySavingsCount: restoredSalarySavings.length,
            masterData: validation.snapshot.masterData,
          },
          metadata: {
            fileName: request.file.originalname,
            summary: validation.summary,
          },
          session,
          operationKey: `backup:restore:${request.requestId}`,
        })

        await session.commitTransaction()
      } catch (error) {
        if (session.inTransaction()) {
          await session.abortTransaction()
        }
        throw error
      } finally {
        await session.endSession()
      }

      response.json({
        message: 'Backup restored successfully.',
        summary: validation.summary,
      })
    },
  )
}
