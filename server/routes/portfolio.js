export const registerPortfolioRoutes = (app, dependencies) => {
  const {
    Deposit,
    canonicalizeDepositAgainstMasterData,
    getMasterData,
    normalizeDepositDoc,
    ownerScopedQuerySchema,
    requireAuth,
    resolvePortfolioContext,
    validateRequest,
  } = dependencies

  app.get('/api/deposits', requireAuth, validateRequest(ownerScopedQuerySchema, 'query'), resolvePortfolioContext, async (request, response) => {
    const [deposits, masterData] = await Promise.all([
      Deposit.find({ ownerUserId: request.portfolioContext.ownerUserId }).lean(),
      getMasterData(request.portfolioContext.ownerUserId, {
        createIfMissing: request.portfolioContext.isOwner,
      }),
    ])
    response.json(
      deposits.map((deposit) =>
        canonicalizeDepositAgainstMasterData(normalizeDepositDoc(deposit), masterData),
      ),
    )
  })
}
