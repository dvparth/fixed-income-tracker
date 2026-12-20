export const registerInvestmentImportRoutes = (app, dependencies) => {
  const {
    Deposit,
    MasterData,
    buildImportMasterChanges,
    crypto,
    getMasterData,
    importQuerySchema,
    importRateLimiter,
    importUpload,
    lockPortfolioForMutation,
    mergeMasterDataForImport,
    mongoose,
    normalizeDepositDoc,
    parseImportWorkbook,
    requireAuth,
    requirePortfolioWriteAccess,
    resolvePortfolioContext,
    validateAndNormalizeImportRows,
    validateRequest,
    writeAdminAuditLog
  } = dependencies

  app.post(
    '/api/investment-import',
    importRateLimiter,
    requireAuth,
    validateRequest(importQuerySchema, 'query'),
    resolvePortfolioContext,
    requirePortfolioWriteAccess,
    importUpload.single('file'),
    async (request, response) => {
      if (!request.file?.buffer) {
        response.status(400).json({ message: 'Upload an .xlsx file in the "file" field.' })
        return
      }

      if (!request.file.originalname?.toLowerCase().endsWith('.xlsx')) {
        response.status(400).json({ message: 'Only .xlsx files are supported.' })
        return
      }
      if (
        request.file.mimetype &&
        !['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip'].includes(request.file.mimetype)
      ) {
        response.status(400).json({ message: 'Invalid workbook content type.' })
        return
      }

      const dryRun = String(request.query.dryRun || 'true').trim().toLowerCase() !== 'false'
      let rows

      try {
        rows = (await parseImportWorkbook(request.file.buffer)).rows
      } catch {
        response.status(400).json({ message: 'The workbook could not be parsed safely.' })
        return
      }
      const existingDeposits = (
        await Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean()
      ).map(normalizeDepositDoc)
      const validation = validateAndNormalizeImportRows({
        rows,
        existingDeposits,
      })
      const masterData = await getMasterData(request.portfolioContext.ownerUserId, {
        createIfMissing: request.portfolioContext.isOwner || request.sessionUser.systemRole === 'admin',
      })
      const masterChanges = buildImportMasterChanges(validation.validRows, masterData)
      const rowErrors = [
        ...validation.errors.map((message) => ({
          rowNumber: null,
          messages: [message],
        })),
        ...validation.rows
          .filter((row) => row.errors.length > 0)
          .map((row) => ({
            rowNumber: row.rowNumber,
            messages: row.errors,
          })),
      ]

      const previewPayload = {
        dryRun,
        parsedRowCount: rows.length,
        validRowCount: validation.validRows.length,
        hasErrors: rowErrors.length > 0,
        rowErrors,
        previewRows: validation.rows.map((row) => ({
          rowNumber: row.rowNumber,
          errors: row.errors,
          investment: row.normalized,
        })),
        masterChanges,
      }

      if (dryRun) {
        response.json(previewPayload)
        return
      }

      if (rowErrors.length > 0) {
        response.status(422).json(previewPayload)
        return
      }

      let confirmedMasterChanges = masterChanges
      const session = await mongoose.startSession()

      try {
        let createdCount = 0

        await session.withTransaction(async () => {
          await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)

          // Duplicate identity validation must use the portfolio snapshot protected
          // by the same mutation guard as the inserts below.
          const currentDeposits = (
            await Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId })
              .session(session)
              .lean()
          ).map(normalizeDepositDoc)
          const currentValidation = validateAndNormalizeImportRows({
            rows,
            existingDeposits: currentDeposits,
          })
          const currentRowErrors = [
            ...currentValidation.errors.map((message) => ({
              rowNumber: null,
              messages: [message],
            })),
            ...currentValidation.rows
              .filter((row) => row.errors.length > 0)
              .map((row) => ({
                rowNumber: row.rowNumber,
                messages: row.errors,
              })),
          ]

          if (currentRowErrors.length > 0) {
            const preview = {
              dryRun: false,
              parsedRowCount: rows.length,
              validRowCount: currentValidation.validRows.length,
              hasErrors: true,
              rowErrors: currentRowErrors,
              previewRows: currentValidation.rows.map((row) => ({
                rowNumber: row.rowNumber,
                errors: row.errors,
                investment: row.normalized,
              })),
              masterChanges,
            }
            throw Object.assign(new Error('The destination portfolio changed; review the updated import preview.'), {
              statusCode: 422,
              responseBody: preview,
            })
          }

          const highestSrNo = currentDeposits.reduce((max, deposit) => {
            const srNo = Number(deposit.srNo)
            return Number.isFinite(srNo) ? Math.max(max, srNo) : max
          }, 0)
          // Master data can also change while this import waits for the owner lock.
          // Re-read it inside the same transaction so a concurrent import or edit
          // cannot be overwritten by the stale preflight snapshot.
          const currentMasterData = await getMasterData(request.portfolioContext.ownerUserId, {
            createIfMissing: request.portfolioContext.isOwner || request.sessionUser.systemRole === 'admin',
            session,
          })
          confirmedMasterChanges = buildImportMasterChanges(currentValidation.validRows, currentMasterData)
          const nextMasterData = mergeMasterDataForImport(currentMasterData, confirmedMasterChanges)

          await MasterData.findOneAndUpdate(
            { ownerUserId: request.portfolioContext.ownerUserId },
            {
              ownerUserId: request.portfolioContext.ownerUserId,
              ...nextMasterData,
            },
            { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true, session },
          ).lean()

          const investmentDocuments = currentValidation.validRows.map((row, index) => ({
            id: `fd-${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${index}`,
            srNo: highestSrNo + index + 1,
            bankName: row.bankName,
            branchCity: row.branchCity,
            holderName: row.holderName,
            fundingSource: row.fundingSource,
            instrumentType: row.instrumentType,
            payoutMode: row.payoutMode,
            yearlyPayoutMonthDay: row.yearlyPayoutMonthDay,
            interestPayoutBeforeTds: row.interestPayoutBeforeTds,
            interestPayoutAfterTds: row.interestPayoutAfterTds,
            accountNumber: row.accountNumber,
            tenureYears: row.tenureYears,
            tenureMonths: row.tenureMonths,
            tenureDays: row.tenureDays,
            interestRate: row.interestRate,
            principalAmount: row.principalAmount,
            investmentDate: row.investmentDate,
            maturityDate: row.maturityDate,
            maturityBeforeTax: row.maturityBeforeTax,
            maturityAfterTax: row.maturityAfterTax,
            totalInterestEarned: row.totalInterestEarned,
            tdsPercent: row.tdsPercent,
            tdsAmount: row.tdsAmount,
            status: row.status,
            allocations: [],
            notes: row.notes,
            ownerUserId: request.portfolioContext.ownerUserId,
            createdByUserId: request.sessionUser.id,
            updatedByUserId: request.sessionUser.id,
            isDeleted: false,
          }))

          const created = await Deposit.create(investmentDocuments, { session, ordered: true })
          createdCount = created.length

          if (request.sessionUser.systemRole === 'admin') {
            await writeAdminAuditLog({
              actor: request.sessionUser,
              action: 'admin.masterData.bulkCreate',
              targetType: 'masterData',
              targetRecordId: request.portfolioContext.ownerUserId,
              targetOwnerUserId: request.portfolioContext.ownerUserId,
              after: nextMasterData,
              metadata: {
                createdValues: confirmedMasterChanges,
              },
              session,
              operationKey: `investment-import:master:${request.requestId}`,
            })

            await writeAdminAuditLog({
              actor: request.sessionUser,
              action: 'admin.investment.bulkImport',
              targetType: 'investment',
              targetRecordId: '',
              targetOwnerUserId: request.portfolioContext.ownerUserId,
              metadata: {
                importedCount: created.length,
                createdValues: confirmedMasterChanges,
                fileName: request.file.originalname,
              },
              session,
              operationKey: `investment-import:bulk:${request.requestId}`,
            })
          }
        })

        response.json({
          importedCount: createdCount,
          masterChanges: confirmedMasterChanges,
          message: `${createdCount} investments imported successfully.`,
        })
      } catch (error) {
        if (error?.statusCode === 422 && error.responseBody) {
          response.status(422).json(error.responseBody)
          return
        }
        throw error
      } finally {
        await session.endSession()
      }
    },
  )
}
