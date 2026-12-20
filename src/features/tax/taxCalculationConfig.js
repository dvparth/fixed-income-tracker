export const DEFAULT_ACCOUNTING_BASIS = 'accrual'

export const getTaxProfileValidationMessage = (ownerProfile) => {
  if (!ownerProfile?.residentialStatus ||
      (!ownerProfile.isHuf &&
        (ownerProfile.age === null ||
          ownerProfile.age === undefined ||
          !Number.isInteger(Number(ownerProfile.age))))) {
    return 'Complete this owner’s tax profile in Masters before calculating tax.'
  }

  if (ownerProfile.isHuf) {
    return 'This owner is an HUF. The current free tax calculation service supports Individual calculations only; HUF tax calculation is not available yet.'
  }

  if (ownerProfile.residentialStatus !== 'resident') {
    return 'The current free tax calculation service supports Resident Individuals only. It cannot yet calculate tax for Resident but Not Ordinarily Resident or Non-Resident taxpayers.'
  }

  return ''
}

export const isTaxCalculationButtonDisabled = (isCalculating, ownerName) =>
  Boolean(isCalculating || !ownerName)
