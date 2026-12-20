export const registerSalarySavingRoutes = (app, dependencies) => {
  const {
    Deposit,
    SalarySaving,
    crypto,
    lockPortfolioForMutation,
    mongoose,
    ownerScopedQuerySchema,
    requireAuth,
    requirePortfolioWriteAccess,
    resolvePortfolioContext,
    salarySavingBodySchema,
    validateRequest,
    writeAdminAuditLog,
    writeRateLimiter,
    idParamSchema,
  } = dependencies

  const normalizeSalarySaving = (saving, investmentById = new Map()) => {
    const unavailable = Array.isArray(saving.unavailable) ? saving.unavailable : []
    const investmentAllocations = Array.isArray(saving.investmentAllocations)
      ? saving.investmentAllocations
      : []
    const unavailableAmount = unavailable.reduce((sum, item) => sum + Number(item.amount || 0), 0)
    const allocationsWithHistory = investmentAllocations.map((item) => {
      const investment = investmentById.get(item.investmentId)
      const isHistorical = Boolean(
        item.isHistorical ||
        (investmentById.size > 0 &&
          (!investment || String(investment.status || '').toLowerCase() === 'closed'))
      )
      return {
        ...item,
        isHistorical,
        investmentLabel: investment?.label || 'Archived or removed investment',
        investmentDate: investment?.investmentDate || '',
        investmentStatus: investment?.status || '',
        parentInvestmentId: investment?.parentInvestmentId || '',
        parentInvestmentLabel: investmentById.get(investment?.parentInvestmentId)?.label || '',
      }
    })
    const investedAmount = allocationsWithHistory.reduce(
      (sum, item) => sum + (item.isHistorical ? 0 : Number(item.amount || 0)),
      0,
    )
    const historicalAmount = allocationsWithHistory.reduce(
      (sum, item) => sum + (item.isHistorical ? Number(item.amount || 0) : 0),
      0,
    )
    return {
      ...saving,
      unavailable,
      investmentAllocations: allocationsWithHistory,
      unavailableAmount,
      investedAmount,
      historicalAmount,
      remainingAmount: Math.max(Number(saving.amount || 0) - unavailableAmount - investedAmount, 0),
    }
  }

  const normalizeSalarySavingForOwner = async (saving, ownerUserId) => {
    const investmentIds = [...new Set(
      (saving.investmentAllocations || []).map((allocation) => allocation.investmentId),
    )]
    const investments = investmentIds.length > 0
      ? await Deposit.find({ ownerUserId, id: { $in: investmentIds } }).lean()
      : []
    const investmentById = new Map(investments.map((investment) => [investment.id, {
      status: investment.status,
      label: `${investment.bankName || 'Investment'} · ${investment.accountNumber || investment.id}`,
      investmentDate: investment.investmentDate,
      parentInvestmentId: investment.parentInvestmentId,
    }]))
    investmentById.forEach((investment) => {
      investment.parentInvestmentLabel = investmentById.get(investment.parentInvestmentId)?.label || ''
    })
    return normalizeSalarySaving(saving, investmentById)
  }

  const sanitizeSalarySavingPayload = async (payload, ownerUserId, excludedSavingId = '', session = null) => {
    const parsed = salarySavingBodySchema.parse(payload)
    const unavailable = (parsed.unavailable || []).map((item) => ({
      id: item.id || crypto.randomUUID(), amount: item.amount, reason: item.reason,
    }))
    const submittedAllocations = (parsed.investmentAllocations || []).map((item) => ({
      id: item.id || crypto.randomUUID(), investmentId: item.investmentId, amount: item.amount,
    }))
    const existingSaving = excludedSavingId
      ? await (session
        ? SalarySaving.findOne({ ownerUserId, id: excludedSavingId }).session(session).lean()
        : SalarySaving.findOne({ ownerUserId, id: excludedSavingId }).lean())
      : null
    const existingInvestmentIds = (existingSaving?.investmentAllocations || []).map((item) => item.investmentId)
    const investmentIds = [...new Set([
      ...submittedAllocations.map((item) => item.investmentId),
      ...existingInvestmentIds,
    ])]
    const investments = investmentIds.length > 0
      ? await (session
        ? Deposit.find({
          ownerUserId,
          id: { $in: investmentIds },
          isDeleted: { $ne: true },
        }).session(session).lean()
        : Deposit.find({
          ownerUserId,
          id: { $in: investmentIds },
          isDeleted: { $ne: true },
        }).lean())
      : []
    const investmentsById = new Map(investments.map((investment) => [investment.id, investment]))
    const unavailableInvestment = submittedAllocations.find((allocation) =>
      String(investmentsById.get(allocation.investmentId)?.status || '').toLowerCase() === 'closed',
    )
    if (unavailableInvestment) {
      throw Object.assign(new Error('Closed investments are history only and cannot receive new salary allocations.'), { statusCode: 400 })
    }
    const submittedInvestmentIds = new Set(submittedAllocations.map((item) => item.investmentId))
    const historicalAllocations = (existingSaving?.investmentAllocations || []).filter((item) => {
      const investment = investmentsById.get(item.investmentId)
      return !submittedInvestmentIds.has(item.investmentId) &&
        (!investment || String(investment.status || '').toLowerCase() === 'closed' || item.isHistorical)
    })
    const investmentAllocations = [...submittedAllocations, ...historicalAllocations]
    const currentAllocations = submittedAllocations
    const allocated = [
      ...unavailable,
      ...currentAllocations,
    ].reduce((sum, item) => sum + Number(item.amount || 0), 0)
    if (allocated > parsed.amount + 0.0001) {
      throw Object.assign(new Error('Invested and unavailable amounts cannot exceed the monthly savings amount.'), { statusCode: 400 })
    }
    const submittedIds = [...new Set(submittedAllocations.map((item) => item.investmentId))]
    if (submittedIds.length > 0 && submittedIds.some((investmentId) => !investmentsById.has(investmentId))) {
        throw Object.assign(new Error('One or more selected investments are unavailable.'), { statusCode: 400 })
    }
    const activeInvestmentIds = submittedIds.filter((investmentId) =>
      String(investmentsById.get(investmentId)?.status || '').toLowerCase() !== 'closed',
    )
    if (activeInvestmentIds.length > 0) {
      const otherSavings = await (session
        ? SalarySaving.find({
          ownerUserId,
          ...(excludedSavingId ? { id: { $ne: excludedSavingId } } : {}),
          'investmentAllocations.investmentId': { $in: activeInvestmentIds },
        }).session(session).lean()
        : SalarySaving.find({
          ownerUserId,
          ...(excludedSavingId ? { id: { $ne: excludedSavingId } } : {}),
          'investmentAllocations.investmentId': { $in: activeInvestmentIds },
        }).lean())
      const linkedByInvestment = new Map()
      otherSavings.forEach((saving) => (saving.investmentAllocations || []).forEach((link) => {
        if (activeInvestmentIds.includes(link.investmentId)) {
          linkedByInvestment.set(link.investmentId, (linkedByInvestment.get(link.investmentId) || 0) + Number(link.amount || 0))
        }
      }))
      currentAllocations.forEach((link) => {
        linkedByInvestment.set(link.investmentId, (linkedByInvestment.get(link.investmentId) || 0) + Number(link.amount || 0))
      })
      const overAllocated = investments.find((investment) =>
        activeInvestmentIds.includes(investment.id) &&
        (linkedByInvestment.get(investment.id) || 0) > Number(investment.principalAmount || 0) + 0.0001,
      )
      if (overAllocated) {
        const linkedAmount = linkedByInvestment.get(overAllocated.id) || 0
        throw Object.assign(new Error(`Salary links for ${overAllocated.bankName || 'this investment'} cannot exceed its investment amount (${Number(overAllocated.principalAmount || 0)}). Currently linked: ${linkedAmount}.`), { statusCode: 400 })
      }
    }
    return { ...parsed, unavailable, investmentAllocations }
  }

  app.get('/api/salary-savings', requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    const [savings, investments] = await Promise.all([
      SalarySaving.find({ ownerUserId: request.portfolioContext.ownerUserId }).sort({ salaryMonth: -1 }).lean(),
      Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId, isDeleted: { $ne: true } }).lean(),
    ])
    const investmentById = new Map(investments.map((item) => [item.id, {
      status: item.status,
      label: `${item.bankName || 'Investment'} · ${item.accountNumber || item.id}`,
      investmentDate: item.investmentDate,
      parentInvestmentId: item.parentInvestmentId,
    }]))
    investmentById.forEach((investment) => {
      investment.parentInvestmentLabel = investmentById.get(investment.parentInvestmentId)?.label || ''
    })
    response.json(savings.map((saving) => normalizeSalarySaving(saving, investmentById)))
  })

  app.post('/api/salary-savings', writeRateLimiter, requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(salarySavingBodySchema), async (request, response) => {
    try {
      let created
      const savingId = `salary-${crypto.randomUUID()}`
      if (mongoose.connection.readyState === 1) {
        const session = await mongoose.startSession()
        try {
          await session.withTransaction(async () => {
            await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
            const payload = await sanitizeSalarySavingPayload(
              request.body,
              request.portfolioContext.ownerUserId,
              '',
              session,
            )
            ;[created] = await SalarySaving.create([{
              ...payload,
              id: savingId,
              ownerUserId: request.portfolioContext.ownerUserId,
              createdByUserId: request.sessionUser.id,
              updatedByUserId: request.sessionUser.id,
            }], { session })
            await writeAdminAuditLog({
              actor: request.sessionUser,
              action: 'admin.salarySaving.create',
              targetType: 'salarySaving',
              targetRecordId: created.id,
              targetOwnerUserId: request.portfolioContext.ownerUserId,
              after: created.toObject(),
              session,
              operationKey: `salary:create:${request.requestId}`,
            })
          })
        } finally {
          await session.endSession()
        }
      } else {
        const payload = await sanitizeSalarySavingPayload(request.body, request.portfolioContext.ownerUserId)
        created = await SalarySaving.create({
          ...payload,
          id: savingId,
          ownerUserId: request.portfolioContext.ownerUserId,
          createdByUserId: request.sessionUser.id,
          updatedByUserId: request.sessionUser.id,
        })
        await writeAdminAuditLog({
          actor: request.sessionUser,
          action: 'admin.salarySaving.create',
          targetType: 'salarySaving',
          targetRecordId: created.id,
          targetOwnerUserId: request.portfolioContext.ownerUserId,
          after: created.toObject(),
          operationKey: `salary:create:${request.requestId}`,
        })
      }
      response.status(201).json(await normalizeSalarySavingForOwner(created.toObject(), request.portfolioContext.ownerUserId))
    } catch (error) {
      if (error?.code === 11000) {
        response.status(409).json({
          message: 'A savings record already exists for this month.',
          requestId: request.requestId,
        })
        return
      }
      if (error?.statusCode === 400) {
        response.status(400).json({ message: error.message, requestId: request.requestId })
        return
      }
      throw error
    }
  })

  app.put('/api/salary-savings/:id', writeRateLimiter, requireAuth, validateRequest(idParamSchema, 'params'), validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, requirePortfolioWriteAccess, validateRequest(salarySavingBodySchema), async (request, response) => {
    try {
      let updated
      if (mongoose.connection.readyState === 1) {
        const session = await mongoose.startSession()
        try {
          await session.withTransaction(async () => {
            await lockPortfolioForMutation(request.portfolioContext.ownerUserId, session)
            const payload = await sanitizeSalarySavingPayload(
              request.body,
              request.portfolioContext.ownerUserId,
              request.params.id,
              session,
            )
            updated = await SalarySaving.findOneAndUpdate(
              { id: request.params.id, ownerUserId: request.portfolioContext.ownerUserId },
              { ...payload, updatedByUserId: request.sessionUser.id },
              { returnDocument: 'after', runValidators: true, session },
            ).lean()
            if (updated) {
              await writeAdminAuditLog({
                actor: request.sessionUser,
                action: 'admin.salarySaving.update',
                targetType: 'salarySaving',
                targetRecordId: request.params.id,
                targetOwnerUserId: request.portfolioContext.ownerUserId,
                after: updated,
                session,
                operationKey: `salary:update:${request.requestId}`,
              })
            }
          })
        } finally {
          await session.endSession()
        }
      } else {
        const payload = await sanitizeSalarySavingPayload(request.body, request.portfolioContext.ownerUserId, request.params.id)
        updated = await SalarySaving.findOneAndUpdate(
          { id: request.params.id, ownerUserId: request.portfolioContext.ownerUserId },
          { ...payload, updatedByUserId: request.sessionUser.id },
          { returnDocument: 'after', runValidators: true },
        ).lean()
        if (updated) {
          await writeAdminAuditLog({
            actor: request.sessionUser,
            action: 'admin.salarySaving.update',
            targetType: 'salarySaving',
            targetRecordId: request.params.id,
            targetOwnerUserId: request.portfolioContext.ownerUserId,
            after: updated,
            operationKey: `salary:update:${request.requestId}`,
          })
        }
      }
      if (!updated) {
        response.status(404).json({ message: 'Salary savings record not found' })
        return
      }
      response.json(await normalizeSalarySavingForOwner(updated, request.portfolioContext.ownerUserId))
    } catch (error) {
      if (error?.code === 11000) {
        response.status(409).json({
          message: 'A savings record already exists for this month.',
          requestId: request.requestId,
        })
        return
      }
      if (error?.statusCode === 400) {
        response.status(400).json({ message: error.message, requestId: request.requestId })
        return
      }
      throw error
    }
  })
}
