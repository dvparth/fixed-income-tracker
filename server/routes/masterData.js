export const registerMasterDataRoutes = (app, dependencies) => {
  const {
    Deposit,
    MasterData,
    buildBranchRenameEffects,
    buildMasterRenameMap,
    emptyMasterData,
    findMasterReferenceViolations,
    getMasterData,
    masterDataBodySchema,
    normalizeMasterData,
    ownerScopedQuerySchema,
    propagateMasterRenames,
    reconcileDepositsWithMasterData,
    requireAuth,
    requirePortfolioWriteAccess,
    resolvePortfolioContext,
    validateRequest,
    writeAdminAuditLog,
    writeRateLimiter,
  } = dependencies

  app.get('/api/master-data', requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    response.json(
      await getMasterData(request.portfolioContext.ownerUserId, {
        createIfMissing: request.portfolioContext.isOwner,
      }),
    )
  })

  app.put(
    '/api/master-data',
    writeRateLimiter,
    requireAuth,
    validateRequest(ownerScopedQuerySchema, 'query'),
    resolvePortfolioContext,
    requirePortfolioWriteAccess,
    validateRequest(masterDataBodySchema),
    async (request, response) => {
      const normalized = normalizeMasterData(request.body || {})
      const previous = await MasterData.findOne({
        ownerUserId: request.portfolioContext.ownerUserId,
      }).lean()
      const previousNormalized = previous ? normalizeMasterData(previous) : emptyMasterData
      const deposits = await Deposit.find({
        ownerUserId: request.portfolioContext.ownerUserId,
        isDeleted: { $ne: true },
      }).lean()
      const referenceViolations = findMasterReferenceViolations(
        deposits,
        previousNormalized,
        normalized,
      )

      if (referenceViolations.length > 0) {
        response.status(400).json({
          error: `Cannot delete referenced master data. ${referenceViolations.join(' ')}`,
        })
        return
      }

      const ownerRenameMap = buildMasterRenameMap(previousNormalized.owners || [], normalized.owners || [])
      const institutionRenameMap = buildMasterRenameMap(
        previousNormalized.institutions || [],
        normalized.institutions || [],
      )
      const instrumentTypeRenameMap = buildMasterRenameMap(
        previousNormalized.instrumentTypes || [],
        normalized.instrumentTypes || [],
      )
      const branchRenameEffects = buildBranchRenameEffects(
        previousNormalized.institutions || [],
        normalized.institutions || [],
      )
      const updated = await MasterData.findOneAndUpdate(
        { ownerUserId: request.portfolioContext.ownerUserId },
        {
          ownerUserId: request.portfolioContext.ownerUserId,
          ...normalized,
        },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      ).lean()
      const updatedNormalized = normalizeMasterData(updated)
      const renamedDepositCount = await propagateMasterRenames(
        request.portfolioContext.ownerUserId,
        {
          ownerRenameMap,
          institutionRenameMap,
          instrumentTypeRenameMap,
          branchRenameEffects,
        },
      )
      const reconciledDepositCount = await reconcileDepositsWithMasterData(
        request.portfolioContext.ownerUserId,
        updatedNormalized,
      )

      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: previous ? 'admin.masterData.update' : 'admin.masterData.create',
        targetType: 'masterData',
        targetRecordId: String(updated._id),
        targetOwnerUserId: request.portfolioContext.ownerUserId,
        before: previous ? previousNormalized : null,
        after: updatedNormalized,
        metadata:
          renamedDepositCount > 0 || reconciledDepositCount > 0
            ? {
                renamedDepositCount,
                reconciledDepositCount,
                ownerRenameMap,
                institutionRenameMap,
                instrumentTypeRenameMap,
                branchRenameEffects,
              }
            : undefined,
      })

      response.json({
        ...updatedNormalized,
        renameEffects: {
          owners: ownerRenameMap,
          institutions: institutionRenameMap,
          instrumentTypes: instrumentTypeRenameMap,
          branches: branchRenameEffects,
          renamedDepositCount,
          reconciledDepositCount,
        },
      })
    },
  )
}
