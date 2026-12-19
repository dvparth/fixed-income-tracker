export const filterSavingsByFinancialYear = (savings, financialYear) => {
  const startYear = Number(String(financialYear || '').split('-')[0])
  if (!Number.isFinite(startYear)) return savings
  return savings.filter((item) => {
    const [year, month] = String(item.salaryMonth || '').split('-').map(Number)
    return year === startYear ? month >= 4 : year === startYear + 1 && month <= 3
  })
}

export const createRenewedInvestmentAllocation = (savingId, investment, parentInvestment, amount) => ({
  id: `${investment.id}-${savingId}`,
  investmentId: investment.id,
  amount: Number(amount),
  investmentLabel: `${investment.bankName || 'Investment'} · ${investment.accountNumber || investment.id}`,
  investmentDate: investment.investmentDate || '',
  investmentStatus: investment.status || '',
  parentInvestmentId: investment.parentInvestmentId || '',
  parentInvestmentLabel: parentInvestment
    ? `${parentInvestment.bankName || 'Investment'} · ${parentInvestment.accountNumber || parentInvestment.id}`
    : '',
})

export const deriveMaturitySalaryAllocations = (savings = [], investments = []) => {
  const investmentById = new Map(investments.map((investment) => [investment.id, investment]))
  const savingById = new Map(savings.map((saving) => [saving.id, saving]))
  const directByInvestment = new Map()

  savings.forEach((saving) => {
    ;(saving.investmentAllocations || []).forEach((allocation) => {
      if (allocation.isMaturityAttributed) return
      const amount = Number(allocation.amount || 0)
      if (amount <= 0) return

      if (!directByInvestment.has(allocation.investmentId)) {
        directByInvestment.set(allocation.investmentId, new Map())
      }
      const allocationsBySaving = directByInvestment.get(allocation.investmentId)
      allocationsBySaving.set(
        saving.id,
        (allocationsBySaving.get(saving.id) || 0) + amount,
      )
    })
  })

  const resolvedAttributions = new Map()
  const resolveInvestmentAttributions = (investmentId, ancestors = new Set()) => {
    if (ancestors.has(investmentId)) {
      return { amountsBySaving: new Map(), hasCycle: true }
    }

    const cached = resolvedAttributions.get(investmentId)
    if (cached) return { amountsBySaving: new Map(cached), hasCycle: false }

    const amountsBySaving = new Map(directByInvestment.get(investmentId) || [])
    const investment = investmentById.get(investmentId)
    if (!investment) return { amountsBySaving, hasCycle: false }

    const nextAncestors = new Set(ancestors)
    nextAncestors.add(investmentId)
    let hasCycle = false
    const explicitAmounts = directByInvestment.get(investmentId) || new Map()

    ;(investment.allocations || []).forEach((allocation) => {
      const eventId = String(allocation.eventId || '')
      if (!eventId.startsWith('maturity:')) return

      const sourceInvestmentId = eventId.slice('maturity:'.length)
      const sourceInvestment = investmentById.get(sourceInvestmentId)
      const maturityCash = Number(sourceInvestment?.maturityAfterTax)
      const reinvestedAmount = Number(allocation.amount || 0)
      if (!sourceInvestment || !Number.isFinite(maturityCash) || maturityCash <= 0 || reinvestedAmount <= 0) {
        return
      }

      const upstream = resolveInvestmentAttributions(sourceInvestmentId, nextAncestors)
      hasCycle = hasCycle || upstream.hasCycle
      const reinvestedShare = Math.min(reinvestedAmount / maturityCash, 1)
      upstream.amountsBySaving.forEach((amount, savingId) => {
        if (explicitAmounts.has(savingId)) return
        amountsBySaving.set(
          savingId,
          (amountsBySaving.get(savingId) || 0) + amount * reinvestedShare,
        )
      })
    })

    if (!hasCycle) resolvedAttributions.set(investmentId, new Map(amountsBySaving))
    return { amountsBySaving, hasCycle }
  }

  const currentDirectBySaving = new Map()
  savings.forEach((saving) => {
    const unavailable = (saving.unavailable || []).reduce(
      (sum, line) => sum + Number(line.amount || 0),
      0,
    )
    const currentDirect = (saving.investmentAllocations || []).reduce((sum, allocation) => {
      if (allocation.isMaturityAttributed || allocation.isHistorical) return sum
      const investment = investmentById.get(allocation.investmentId)
      return investment && String(investment.status || '').toLowerCase() !== 'closed'
        ? sum + Number(allocation.amount || 0)
        : sum
    }, 0)
    currentDirectBySaving.set(
      saving.id,
      Math.max(Number(saving.amount || 0) - unavailable - currentDirect, 0),
    )
  })

  const currentDirectByInvestment = new Map()
  savings.forEach((saving) => {
    ;(saving.investmentAllocations || []).forEach((allocation) => {
      if (allocation.isMaturityAttributed || allocation.isHistorical) return
      const investment = investmentById.get(allocation.investmentId)
      if (!investment || String(investment.status || '').toLowerCase() === 'closed') return
      currentDirectByInvestment.set(
        allocation.investmentId,
        (currentDirectByInvestment.get(allocation.investmentId) || 0) + Number(allocation.amount || 0),
      )
    })
  })

  const orderedInvestments = [...investments].sort((left, right) =>
    String(left.investmentDate || '').localeCompare(String(right.investmentDate || '')) ||
    String(left.id).localeCompare(String(right.id)),
  )
  const derivedBySaving = new Map()

  orderedInvestments.forEach((investment) => {
    if (investment.parentInvestmentId) return

    const explicitAmounts = directByInvestment.get(investment.id) || new Map()
    const { amountsBySaving } = resolveInvestmentAttributions(investment.id)
    const isCurrent = String(investment.status || '').toLowerCase() !== 'closed'
    const principal = Number(investment.principalAmount || 0)
    let remainingInvestmentCapacity = Math.max(
      principal - (currentDirectByInvestment.get(investment.id) || 0),
      0,
    )

    amountsBySaving.forEach((potentialAmount, savingId) => {
      if (explicitAmounts.has(savingId)) return
      const saving = savingById.get(savingId)
      if (!saving || potentialAmount <= 0) return

      const amount = isCurrent
        ? Math.min(
            potentialAmount,
            currentDirectBySaving.get(savingId) || 0,
            remainingInvestmentCapacity,
          )
        : Math.min(potentialAmount, remainingInvestmentCapacity)
      if (amount <= 0) return

      if (!derivedBySaving.has(savingId)) derivedBySaving.set(savingId, [])
      derivedBySaving.get(savingId).push({
        id: `maturity-attribution-${investment.id}-${savingId}`,
        investmentId: investment.id,
        amount,
        investmentLabel: `${investment.bankName || 'Investment'} · ${investment.accountNumber || investment.id}`,
        investmentDate: investment.investmentDate || '',
        investmentStatus: investment.status || '',
        parentInvestmentId: investment.parentInvestmentId || '',
        parentInvestmentLabel: investmentById.get(investment.parentInvestmentId)
          ? `${investmentById.get(investment.parentInvestmentId).bankName || 'Investment'} · ${investmentById.get(investment.parentInvestmentId).accountNumber || investment.parentInvestmentId}`
          : '',
        isMaturityAttributed: true,
      })

      if (isCurrent) {
        currentDirectBySaving.set(
          savingId,
          Math.max((currentDirectBySaving.get(savingId) || 0) - amount, 0),
        )
        remainingInvestmentCapacity = Math.max(remainingInvestmentCapacity - amount, 0)
      }
    })
  })

  return savings.map((saving) => ({
    ...saving,
    investmentAllocations: [
      ...(saving.investmentAllocations || []),
      ...(derivedBySaving.get(saving.id) || []),
    ],
  }))
}

export const splitInvestmentAllocations = (saving, investments = []) => {
  const canResolveInvestments = investments.length > 0
  const investmentById = new Map(investments.map((investment) => [investment.id, investment]))
  const current = []
  const history = []

  ;(saving.investmentAllocations || []).forEach((allocation) => {
    const investment = investmentById.get(allocation.investmentId)
    const isHistorical = Boolean(
      allocation.isHistorical ||
      (canResolveInvestments && (!investment || String(investment.status || '').toLowerCase() === 'closed')),
    )
    const enrichedAllocation = { ...allocation, isHistorical }
    ;(isHistorical ? history : current).push(enrichedAllocation)
  })

  return { current, history }
}

export const summarizeSavings = (savings, investments = []) => savings.reduce((totals, item) => {
  const unavailable = Number(item.unavailableAmount ??
    (item.unavailable || []).reduce((sum, line) => sum + Number(line.amount || 0), 0))
  const hasAllocationDetails = Array.isArray(item.investmentAllocations)
  const invested = hasAllocationDetails
    ? splitInvestmentAllocations(item, investments).current.reduce(
        (sum, line) => sum + Number(line.amount || 0),
        0,
      )
    : Number(item.investedAmount || 0)
  const remaining = Math.max(Number(item.amount || 0) - unavailable - invested, 0)

  return {
    savings: totals.savings + Number(item.amount || 0),
    invested: totals.invested + invested,
    unavailable: totals.unavailable + unavailable,
    remaining: totals.remaining + remaining,
  }
}, { savings: 0, invested: 0, unavailable: 0, remaining: 0 })

export const summarizeInvestmentSalaryFunding = (savings, editingId, principalAmount, investments = []) => {
  const amount = Number(principalAmount || 0)
  if (!editingId) return { total: 0, outsideAmount: amount, links: [] }

  const links = savings.flatMap((saving) =>
    splitInvestmentAllocations(saving, investments).current
      .filter((link) => link.investmentId === editingId)
      .map((link) => ({
        salaryMonth: saving.salaryMonth,
        amount: Number(link.amount || 0),
        ...(link.isMaturityAttributed ? { isMaturityAttributed: true } : {}),
      })),
  )
  const total = links.reduce((sum, link) => sum + link.amount, 0)
  return { total, outsideAmount: Math.max(amount - total, 0), links }
}