export const registerInvestmentRoutes = (app, dependencies) => {
  const {
    Deposit,
    SalarySaving,
    backupRestoreRateLimiter,
    buildUpdateQuery,
    crypto,
    depositCreateBodySchema,
    depositCompleteUpdateBodySchema,
    depositUpdateBodySchema,
    mergeDepositUpdate,
    getArchiveDependents,
    idParamSchema,
    investmentRenewalBodySchema,
    lockPortfolioForMutation,
    mongoose,
    normalizeDepositDoc,
    ownerScopedQuerySchema,
    removeFundingLinksForDeletedDeposit,
    requireAdmin,
    requireAuth,
    requirePortfolioWriteAccess,
    resolvePortfolioContext,
    sanitizeDepositWritePayload,
    sanitizeDepositUpdatePayload,
    validateRequest,
    validatePortfolioCashIntegrity,
    writeAdminAuditLog,
    writeRateLimiter
  } = dependencies

  app.post('/api/deposits', writeRateLimiter, requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(depositCreateBodySchema), async (request, response) => {
    const depositPayload = sanitizeDepositWritePayload(request.body)
    delete depositPayload.parentInvestmentId
    if (!depositPayload.id) {
      depositPayload.id = `fd-${crypto.randomUUID()}`
    }
    let created
    let auditInsideTransaction = false
    if (mongoose.connection.readyState === 1) {
      auditInsideTransaction = true
      const session = await mongoose.startSession()
      try {
        await session.withTransaction(async () => {
        await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
        const existingDeposits = (
          await Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).session(session).lean()
        ).map(normalizeDepositDoc)
        const resultingDeposits = [
          ...existingDeposits,
          {
            ...depositPayload,
            id: depositPayload.id || `fd-${crypto.randomUUID()}`,
            ownerUserId: request.portfolioContext.ownerUserId,
          },
        ]
        const cashValidation = validatePortfolioCashIntegrity({
          deposits: resultingDeposits,
          ownerUserId: request.portfolioContext.ownerUserId,
        })
        if (!cashValidation.valid) {
          const error = new Error('Cash allocation validation failed')
          error.statusCode = 400
          error.issues = cashValidation.issues
          throw error
        }
        ;[created] = await Deposit.create([{
          ...depositPayload,
          ownerUserId: request.portfolioContext.ownerUserId,
          createdByUserId: request.sessionUser.id,
          updatedByUserId: request.sessionUser.id,
        }], { session })
        await writeAdminAuditLog({
          actor: request.sessionUser,
          action: 'admin.investment.create',
          targetType: 'investment',
          targetRecordId: created.id,
          targetOwnerUserId: request.portfolioContext.ownerUserId,
          after: normalizeDepositDoc(created.toObject()),
          session,
          operationKey: `investment:create:${request.requestId}`,
        })
        })
      } catch (error) {
        if (error?.statusCode === 400) {
          response.status(400).json({
            message: error.message,
            requestId: request.requestId,
            issues: error.issues || [],
          })
          return
        }
        throw error
      } finally {
        await session.endSession()
      }
    } else {
      const existingDeposits = (
        await Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean()
      ).map(normalizeDepositDoc)
      const resultingDeposits = [
        ...existingDeposits,
        {
          ...depositPayload,
          id: depositPayload.id,
          ownerUserId: request.portfolioContext.ownerUserId,
        },
      ]
      const cashValidation = validatePortfolioCashIntegrity({
        deposits: resultingDeposits,
        ownerUserId: request.portfolioContext.ownerUserId,
      })
      if (!cashValidation.valid) {
        response.status(400).json({
          message: 'Cash allocation validation failed',
          requestId: request.requestId,
          issues: cashValidation.issues,
        })
        return
      }
      created = await Deposit.create({
        ...depositPayload,
        ownerUserId: request.portfolioContext.ownerUserId,
        createdByUserId: request.sessionUser.id,
        updatedByUserId: request.sessionUser.id,
      })
    }

    if (!auditInsideTransaction) {
      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: 'admin.investment.create',
        targetType: 'investment',
        targetRecordId: created.id,
        targetOwnerUserId: request.portfolioContext.ownerUserId,
        after: normalizeDepositDoc(created.toObject()),
        operationKey: `investment:create:${request.requestId}`,
      })
    }

    response.status(201).json(normalizeDepositDoc(created.toObject()))
  })

  app.put('/api/deposits/:id', writeRateLimiter, requireAuth, validateRequest(idParamSchema, 'params'), validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(depositUpdateBodySchema), async (request, response) => {
    const existing = await Deposit.findOne(
      buildUpdateQuery(request.params.id, request.portfolioContext.ownerUserId),
    ).lean()

    if (!existing) {
      response.status(404).json({ message: 'Deposit not found' })
      return
    }

    if (
      Object.prototype.hasOwnProperty.call(request.body, 'isDeleted') &&
      Boolean(request.body.isDeleted) !== Boolean(existing.isDeleted)
    ) {
      response.status(400).json({
        message: 'Archive status cannot be changed through an ordinary update.',
        requestId: request.requestId,
      })
      return
    }

    if (
      Object.prototype.hasOwnProperty.call(request.body, 'id') &&
      String(request.body.id || '') !== String(existing.id || request.params.id)
    ) {
      response.status(400).json({
        message: 'Investment ID cannot be changed.',
        requestId: request.requestId,
      })
      return
    }
    if (
      Object.prototype.hasOwnProperty.call(request.body, 'parentInvestmentId') &&
      String(request.body.parentInvestmentId || '') !== String(existing.parentInvestmentId || '')
    ) {
      response.status(400).json({
        message: 'Parent investment lineage cannot be changed through an ordinary update.',
        requestId: request.requestId,
      })
      return
    }
    if (
      Object.prototype.hasOwnProperty.call(request.body, 'srNo') &&
      Number(request.body.srNo) !== Number(existing.srNo)
    ) {
      response.status(400).json({
        message: 'Serial number cannot be changed through an ordinary update.',
        requestId: request.requestId,
      })
      return
    }

    const depositPayload = sanitizeDepositUpdatePayload(request.body)
    const completeInvestment = mergeDepositUpdate(existing, depositPayload)
    const completeValidation = depositCompleteUpdateBodySchema.safeParse(completeInvestment)
    if (!completeValidation.success) {
      response.status(400).json({
        message: 'Request validation failed',
        requestId: request.requestId,
        issues: completeValidation.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
      return
    }
    let updated
    let auditInsideTransaction = false
    if (mongoose.connection.readyState === 1) {
      auditInsideTransaction = true
      const session = await mongoose.startSession()
      try {
        await session.withTransaction(async () => {
          await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
          const portfolioDeposits = (
            await Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).session(session).lean()
          ).map(normalizeDepositDoc)
          const resultingPortfolio = portfolioDeposits.map((deposit) =>
            String(deposit.id) === String(existing.id)
              ? { ...deposit, ...depositPayload, id: existing.id, ownerUserId: request.portfolioContext.ownerUserId }
              : deposit,
          )
          const cashValidation = validatePortfolioCashIntegrity({
            deposits: resultingPortfolio,
            ownerUserId: request.portfolioContext.ownerUserId,
          })
          if (!cashValidation.valid) {
            const error = new Error('Cash allocation validation failed')
            error.statusCode = 400
            error.issues = cashValidation.issues
            throw error
          }
          updated = await Deposit.findOneAndUpdate(
            buildUpdateQuery(request.params.id, request.portfolioContext.ownerUserId),
            {
              ...depositPayload,
              ownerUserId: request.portfolioContext.ownerUserId,
              updatedByUserId: request.sessionUser.id,
            },
            { returnDocument: 'after', upsert: false, runValidators: true, session },
          ).lean()
          if (!updated) {
            const error = new Error('Deposit not found')
            error.statusCode = 404
            throw error
          }
          await writeAdminAuditLog({
            actor: request.sessionUser,
            action: 'admin.investment.update',
            targetType: 'investment',
            targetRecordId: request.params.id,
            targetOwnerUserId: request.portfolioContext.ownerUserId,
            before: normalizeDepositDoc(existing),
            after: normalizeDepositDoc(updated),
            session,
            operationKey: `investment:update:${request.requestId}`,
          })
        })
      } catch (error) {
        if (error?.statusCode === 400) {
          response.status(400).json({
            message: error.message,
            requestId: request.requestId,
            issues: error.issues || [],
          })
          return
        }
        throw error
      } finally {
        await session.endSession()
      }
    } else {
      const portfolioDeposits = (
        await Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean()
      ).map(normalizeDepositDoc)
      const resultingPortfolio = portfolioDeposits.map((deposit) =>
        String(deposit.id) === String(existing.id)
          ? { ...deposit, ...depositPayload, id: existing.id, ownerUserId: request.portfolioContext.ownerUserId }
          : deposit,
      )
      const cashValidation = validatePortfolioCashIntegrity({
        deposits: resultingPortfolio,
        ownerUserId: request.portfolioContext.ownerUserId,
      })
      if (!cashValidation.valid) {
        response.status(400).json({
          message: 'Cash allocation validation failed',
          requestId: request.requestId,
          issues: cashValidation.issues,
        })
        return
      }
      updated = await Deposit.findOneAndUpdate(
        buildUpdateQuery(request.params.id, request.portfolioContext.ownerUserId),
        {
          ...depositPayload,
          ownerUserId: request.portfolioContext.ownerUserId,
          updatedByUserId: request.sessionUser.id,
        },
        { returnDocument: 'after', upsert: false, runValidators: true },
      ).lean()
    }

    if (!auditInsideTransaction) {
      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: 'admin.investment.update',
        targetType: 'investment',
        targetRecordId: request.params.id,
        targetOwnerUserId: request.portfolioContext.ownerUserId,
        before: normalizeDepositDoc(existing),
        after: normalizeDepositDoc(updated),
        operationKey: `investment:update:${request.requestId}`,
      })
    }

    response.json(normalizeDepositDoc(updated))
  })

  app.post('/api/deposits/:id/renew', writeRateLimiter, requireAuth, validateRequest(idParamSchema, 'params'), validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(investmentRenewalBodySchema), async (request, response) => {
    const ownerUserId = request.portfolioContext.ownerUserId
    const parentInvestmentId = request.params.id
    const closedInvestment = sanitizeDepositWritePayload(request.body.closedInvestment)
    const successorInvestment = sanitizeDepositWritePayload(request.body.successorInvestment)

    if (closedInvestment.id !== parentInvestmentId || closedInvestment.status !== 'Closed') {
      response.status(400).json({ message: 'Renewal must close the selected parent investment.', requestId: request.requestId })
      return
    }
    if (!successorInvestment.id || successorInvestment.id === parentInvestmentId) {
      response.status(400).json({ message: 'Renewal must create a distinct successor investment.', requestId: request.requestId })
      return
    }
    successorInvestment.parentInvestmentId = parentInvestmentId
    if (String(successorInvestment.status || '').toLowerCase() === 'closed') {
      response.status(400).json({ message: 'A renewal successor must be open.', requestId: request.requestId })
      return
    }

    const requestedAllocations = request.body.salaryAllocations || []
    const requestedSavingIds = new Set()
    for (const allocation of requestedAllocations) {
      if (requestedSavingIds.has(allocation.salarySavingId)) {
        response.status(400).json({ message: 'A salary month can only be assigned once per renewal.', requestId: request.requestId })
        return
      }
      requestedSavingIds.add(allocation.salarySavingId)
    }
    const assignedTotal = requestedAllocations.reduce((sum, allocation) => sum + allocation.amount, 0)
    if (assignedTotal > Number(successorInvestment.principalAmount || 0) + 0.0001) {
      response.status(400).json({ message: 'Salary amounts assigned to the successor cannot exceed its principal.', requestId: request.requestId })
      return
    }

    const validateRenewalState = (currentParent, portfolioInvestments, savings) => {
      const transactionClosedInvestment = { ...closedInvestment }
      for (const field of ['parentInvestmentId', 'srNo']) {
        if (currentParent[field] === undefined || currentParent[field] === null) {
          delete transactionClosedInvestment[field]
        } else {
          transactionClosedInvestment[field] = currentParent[field]
        }
      }

      const normalizedInvestments = portfolioInvestments.map(normalizeDepositDoc)
      const investmentById = new Map(normalizedInvestments.map((investment) => [investment.id, investment]))
      const projectedRenewalPortfolio = normalizedInvestments.map((deposit) =>
        String(deposit.id) === String(parentInvestmentId)
          ? { ...deposit, ...transactionClosedInvestment, ownerUserId, id: parentInvestmentId }
          : deposit,
      )
      projectedRenewalPortfolio.push({
        ...successorInvestment,
        ownerUserId,
        id: successorInvestment.id,
        parentInvestmentId,
      })
      const cashValidation = validatePortfolioCashIntegrity({
        deposits: projectedRenewalPortfolio,
        ownerUserId,
      })
      if (!cashValidation.valid) {
        const invalid = new Error('Cash allocation validation failed')
        invalid.statusCode = 400
        invalid.issues = cashValidation.issues
        throw invalid
      }

      const linkedBySavingId = new Map()
      savings.forEach((saving) => {
        const linkedAmount = (saving.investmentAllocations || [])
          .filter((link) => link.investmentId === parentInvestmentId && !link.isHistorical)
          .reduce((sum, link) => sum + Number(link.amount || 0), 0)
        if (linkedAmount > 0) linkedBySavingId.set(saving.id, { saving, linkedAmount })
      })

      for (const allocation of requestedAllocations) {
        if (allocation.amount === 0) continue
        const source = linkedBySavingId.get(allocation.salarySavingId)
        if (!source) {
          const invalid = new Error('Salary allocations must come from salary months linked to the parent investment.')
          invalid.statusCode = 400
          throw invalid
        }
        if (allocation.amount > source.linkedAmount + 0.0001) {
          const invalid = new Error(`Salary allocation for ${source.saving.salaryMonth} cannot exceed its amount linked to the parent investment (${source.linkedAmount}).`)
          invalid.statusCode = 400
          throw invalid
        }
        const otherActiveAmount = (source.saving.investmentAllocations || [])
          .filter((link) => {
            const linkedInvestment = investmentById.get(link.investmentId)
            return link.investmentId !== parentInvestmentId &&
              !link.isHistorical &&
              linkedInvestment &&
              String(linkedInvestment.status || '').toLowerCase() !== 'closed'
          })
          .reduce((sum, link) => sum + Number(link.amount || 0), 0)
        const unavailableAmount = (source.saving.unavailable || [])
          .reduce((sum, item) => sum + Number(item.amount || 0), 0)
        if (otherActiveAmount + unavailableAmount + allocation.amount > Number(source.saving.amount || 0) + 0.0001) {
          const invalid = new Error(`Salary allocations for ${source.saving.salaryMonth} exceed its target amount.`)
          invalid.statusCode = 400
          throw invalid
        }
      }
      return { linkedBySavingId, transactionClosedInvestment }
    }

    // Fast preflight preserves immediate business-rule feedback. The exact same
    // checks are repeated against fresh reads after the transaction lock is held.
    try {
      const preflightParent = await Deposit.findOne(
        buildUpdateQuery(parentInvestmentId, ownerUserId),
      ).lean()
      if (!preflightParent) {
        const missing = new Error('Investment not found.')
        missing.statusCode = 404
        throw missing
      }
      if (String(preflightParent.status || '').toLowerCase() === 'closed') {
        const conflict = new Error('A closed investment cannot be renewed again.')
        conflict.statusCode = 409
        throw conflict
      }
      const [preflightInvestments, preflightSavings] = await Promise.all([
        Deposit.find({ ownerUserId }).lean(),
        SalarySaving.find({ ownerUserId }).lean(),
      ])
      validateRenewalState(preflightParent, preflightInvestments, preflightSavings)
    } catch (error) {
      if ([400, 404, 409].includes(error?.statusCode)) {
        response.status(error.statusCode).json({
          message: error.message,
          requestId: request.requestId,
          ...(error.issues ? { issues: error.issues } : {}),
        })
        return
      }
      throw error
    }

    let savedParent
    let savedSuccessor
    const runRenewal = async (session) => {
      if (session) await lockPortfolioForMutation(ownerUserId, session)
      const withSession = (query) => session ? query.session(session) : query

      // Re-read every state-dependent input after acquiring the owner lock.
      const currentParent = await withSession(Deposit.findOne(
        buildUpdateQuery(parentInvestmentId, ownerUserId),
      )).lean()
      if (!currentParent) {
        const missing = new Error('Investment not found.')
        missing.statusCode = 404
        throw missing
      }
      if (String(currentParent.status || '').toLowerCase() === 'closed') {
        const conflict = new Error('A closed investment cannot be renewed again.')
        conflict.statusCode = 409
        throw conflict
      }

      const portfolioInvestments = await withSession(Deposit.find({ ownerUserId })).lean()
      const savings = await withSession(SalarySaving.find({ ownerUserId })).lean()
      const { linkedBySavingId, transactionClosedInvestment } = validateRenewalState(
        currentParent,
        portfolioInvestments,
        savings,
      )

      const saved = await Deposit.findOneAndUpdate(
        {
          ...buildUpdateQuery(parentInvestmentId, ownerUserId),
          status: { $ne: 'Closed' },
        },
        {
          ...transactionClosedInvestment,
          ownerUserId,
          updatedByUserId: request.sessionUser.id,
        },
        { returnDocument: 'after', upsert: false, ...(session ? { session } : {}) },
      ).lean()
      savedParent = saved
      if (!savedParent) {
        const conflict = new Error('The parent investment was changed before renewal.')
        conflict.statusCode = 409
        throw conflict
      }

      const [createdSuccessor] = await Deposit.create([{
        ...successorInvestment,
        ownerUserId,
        createdByUserId: request.sessionUser.id,
        updatedByUserId: request.sessionUser.id,
      }], session ? { session } : {})
      savedSuccessor = normalizeDepositDoc(createdSuccessor.toObject())

      for (const allocation of requestedAllocations) {
        if (allocation.amount <= 0) continue
        const source = linkedBySavingId.get(allocation.salarySavingId)
        const updatedSaving = await SalarySaving.findOneAndUpdate(
          {
            id: allocation.salarySavingId,
            ownerUserId,
            investmentAllocations: {
              $elemMatch: {
                investmentId: parentInvestmentId,
                isHistorical: { $ne: true },
              },
            },
          },
          {
            $push: {
              investmentAllocations: {
                id: crypto.randomUUID(),
                investmentId: savedSuccessor.id,
                amount: allocation.amount,
              },
            },
            updatedByUserId: request.sessionUser.id,
          },
          { returnDocument: 'after', ...(session ? { session } : {}) },
        ).lean()
        if (!updatedSaving || !source) {
          const conflict = new Error(`Salary month ${source?.saving.salaryMonth || allocation.salarySavingId} changed before renewal.`)
          conflict.statusCode = 409
          throw conflict
        }
      }

      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: 'admin.investment.update',
        targetType: 'investment',
        targetRecordId: parentInvestmentId,
        targetOwnerUserId: ownerUserId,
        before: normalizeDepositDoc(currentParent),
        after: normalizeDepositDoc(savedParent),
        ...(session ? { session } : {}),
      })
      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: 'admin.investment.create',
        targetType: 'investment',
        targetRecordId: savedSuccessor.id,
        targetOwnerUserId: ownerUserId,
        after: savedSuccessor,
        ...(session ? { session } : {}),
      })
    }

    try {
      const session = await mongoose.startSession()
      try {
        await session.withTransaction(() => runRenewal(session))
      } finally {
        await session.endSession()
      }
    } catch (error) {
      if ([400, 404, 409].includes(error?.statusCode)) {
        response.status(error.statusCode).json({
          message: error.message,
          requestId: request.requestId,
          ...(error.issues ? { issues: error.issues } : {}),
        })
        return
      }
      throw error
    }

    response.status(201).json({
      parent: normalizeDepositDoc(savedParent),
      successor: savedSuccessor,
    })
  })

  app.post('/api/deposits/:id/archive', writeRateLimiter, requireAuth, validateRequest(idParamSchema, 'params'), validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, async (request, response) => {
    const ownerUserId = request.portfolioContext.ownerUserId
    let archivedResult
    const runArchive = async (session) => {
      if (session) await lockPortfolioForMutation(ownerUserId, session)
      const withSession = (query) => session ? query.session(session) : query
      const existing = await withSession(Deposit.findOne(
        buildUpdateQuery(request.params.id, ownerUserId),
      )).lean()

      if (!existing) {
        const missing = new Error('Deposit not found')
        missing.statusCode = 404
        throw missing
      }

      const normalizedExisting = normalizeDepositDoc(existing)
      if (normalizedExisting.isDeleted) {
        archivedResult = normalizedExisting
        return
      }

      const salaryLinks = await withSession(SalarySaving.find({
        ownerUserId,
        'investmentAllocations.investmentId': request.params.id,
      })).lean()
      if (salaryLinks.length > 0) {
        const conflict = new Error('Cannot archive this investment while it is linked to salary savings. Remove or reassign the salary link first.')
        conflict.statusCode = 409
        throw conflict
      }

      const ownerDeposits = (
        await withSession(Deposit.find({ ownerUserId })).lean()
      ).map(normalizeDepositDoc)
      const dependents = getArchiveDependents(normalizedExisting, ownerDeposits)
      if (dependents.length > 0) {
        const dependentLabels = dependents
          .map((deposit) => deposit.accountNumber || deposit.bankName || deposit.id)
          .join(', ')
        const conflict = new Error(`Cannot archive this investment because it is still used as a funding source by: ${dependentLabels}`)
        conflict.statusCode = 409
        conflict.dependents = dependents
        throw conflict
      }

      const archived = await Deposit.findOneAndUpdate(
        buildUpdateQuery(request.params.id, ownerUserId),
        {
          isDeleted: true,
          deletedAt: new Date().toISOString(),
          updatedByUserId: request.sessionUser.id,
        },
        { returnDocument: 'after', upsert: false, ...(session ? { session } : {}) },
      ).lean()
      if (!archived) {
        const missing = new Error('Deposit not found')
        missing.statusCode = 404
        throw missing
      }
      archivedResult = normalizeDepositDoc(archived)

      await writeAdminAuditLog({
        actor: request.sessionUser,
        action: 'admin.investment.archive',
        targetType: 'investment',
        targetRecordId: request.params.id,
        targetOwnerUserId: ownerUserId,
        before: normalizedExisting,
        after: archivedResult,
        ...(session ? { session } : {}),
      })
    }

    try {
      if (mongoose.connection.readyState === 1) {
        const session = await mongoose.startSession()
        try {
          await session.withTransaction(() => runArchive(session))
        } finally {
          await session.endSession()
        }
      } else {
        await runArchive(null)
      }
    } catch (error) {
      if ([404, 409].includes(error?.statusCode)) {
        response.status(error.statusCode).json({
          message: error.message,
          requestId: request.requestId,
          ...(error.dependents ? { dependents: error.dependents } : {}),
        })
        return
      }
      throw error
    }

    response.json(archivedResult)
  })

  app.delete(
    '/api/deposits/:id',
    backupRestoreRateLimiter,
    requireAuth,
    validateRequest(idParamSchema, 'params'),
    validateRequest(ownerScopedQuerySchema, 'query'),
    resolvePortfolioContext,
    requireAdmin,
    async (request, response) => {
      const existing = await Deposit.findOne(
        buildUpdateQuery(request.params.id, request.portfolioContext.ownerUserId),
      ).lean()

      if (!existing) {
        response.status(404).json({ message: 'Deposit not found' })
        return
      }

      const salaryLinks = await SalarySaving.countDocuments({
        ownerUserId: request.portfolioContext.ownerUserId,
        'investmentAllocations.investmentId': request.params.id,
      })
      if (salaryLinks > 0) {
        response.status(409).json({
          message: 'Cannot permanently delete this investment while it is linked to salary savings. Remove or reassign the salary link first.',
        })
        return
      }
      let cleanedChildren = []
      if (mongoose.connection.readyState === 1) {
        const session = await mongoose.startSession()
        try {
          await session.withTransaction(async () => {
            await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
            const lockedExisting = await Deposit.findOne(
              buildUpdateQuery(request.params.id, request.portfolioContext.ownerUserId),
              null,
              { session },
            ).lean()
            if (!lockedExisting) {
              const error = new Error('Deposit not found')
              error.statusCode = 404
              throw error
            }
            const lockedSalaryLinks = await SalarySaving.countDocuments({
              ownerUserId: request.portfolioContext.ownerUserId,
              'investmentAllocations.investmentId': request.params.id,
            }).session(session)
            if (lockedSalaryLinks > 0) {
              const error = new Error('Cannot permanently delete this investment while it is linked to salary savings.')
              error.statusCode = 409
              throw error
            }
            cleanedChildren = await removeFundingLinksForDeletedDeposit({
              deletedDeposit: normalizeDepositDoc(lockedExisting),
              ownerUserId: request.portfolioContext.ownerUserId,
              actor: request.sessionUser,
              session,
            })
            await Deposit.deleteOne({
              id: request.params.id,
              ownerUserId: request.portfolioContext.ownerUserId,
            }, { session })
            await writeAdminAuditLog({
              actor: request.sessionUser,
              action: 'admin.investment.delete',
              targetType: 'investment',
              targetRecordId: request.params.id,
              targetOwnerUserId: request.portfolioContext.ownerUserId,
              before: normalizeDepositDoc(lockedExisting),
              metadata: {
                cleanedFundingLinks: cleanedChildren,
              },
              session,
            })
          })
        } finally {
          await session.endSession()
        }
      } else {
        cleanedChildren = await removeFundingLinksForDeletedDeposit({
          deletedDeposit: normalizeDepositDoc(existing),
          ownerUserId: request.portfolioContext.ownerUserId,
          actor: request.sessionUser,
        })
        await Deposit.deleteOne({
          id: request.params.id,
          ownerUserId: request.portfolioContext.ownerUserId,
        })
        await writeAdminAuditLog({
          actor: request.sessionUser,
          action: 'admin.investment.delete',
          targetType: 'investment',
          targetRecordId: request.params.id,
          targetOwnerUserId: request.portfolioContext.ownerUserId,
          before: normalizeDepositDoc(existing),
          metadata: {
            cleanedFundingLinks: cleanedChildren,
          },
        })
      }

      response.json({ ok: true })
    },
  )
}
