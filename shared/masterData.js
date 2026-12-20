const normalizeText = (value) => String(value || '').trim().toLowerCase()

export const OWNER_TYPE_OPTIONS = [
  'Individual',
  'Spouse',
  'Parent',
  'Child',
  'HUF',
  'Joint',
  'Other',
]

export const RESIDENTIAL_STATUS_OPTIONS = [
  { value: 'resident', label: 'Resident' },
  { value: 'rnor', label: 'Resident but Not Ordinarily Resident' },
  { value: 'non-resident', label: 'Non-Resident' },
]

const createMasterId = (value) =>
  normalizeText(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'item'

const dedupeByName = (items) => {
  const seen = new Set()

  return items.filter((item) => {
    const key = normalizeText(item.name)
    if (!key || seen.has(key)) {
      return false
    }

    seen.add(key)
    return true
  })
}

const normalizeNamedItems = (items = []) =>
  dedupeByName(
    items
      .map((item) => {
        if (typeof item === 'string') {
          const name = item.trim()
          return name ? { id: createMasterId(name), name } : null
        }

        const name = String(item?.name || '').trim()
        if (!name) {
          return null
        }

        return {
          id: String(item.id || createMasterId(name)).trim(),
          name,
        }
      })
      .filter(Boolean),
  )

const normalizeOwners = (owners = []) =>
  dedupeByName(
    owners
      .map((owner) => {
        if (typeof owner === 'string') {
          const name = owner.trim()
          return name
            ? {
                id: createMasterId(name),
                name,
                aliases: [],
                ownerType: 'Individual',
                isHuf: false,
                age: null,
                residentialStatus: '',
                taxSlabRate: 0,
              }
            : null
        }

        const name = String(owner?.name || '').trim()
        if (!name) {
          return null
        }

        return {
          id: String(owner.id || createMasterId(name)).trim(),
          name,
          ownerType: OWNER_TYPE_OPTIONS.includes(String(owner.ownerType || '').trim())
            ? String(owner.ownerType || '').trim()
            : 'Individual',
          isHuf: owner.isHuf === true || (owner.isHuf === undefined && String(owner.ownerType || '').trim().toLowerCase() === 'huf'),
          age: (owner.isHuf === true || (owner.isHuf === undefined && String(owner.ownerType || '').trim().toLowerCase() === 'huf')) || owner.age === '' || owner.age === null || owner.age === undefined || !Number.isInteger(Number(owner.age)) || Number(owner.age) < 0 || Number(owner.age) > 120
            ? null
            : Number(owner.age),
          residentialStatus: RESIDENTIAL_STATUS_OPTIONS.some((status) => status.value === String(owner.residentialStatus || '').trim())
            ? String(owner.residentialStatus).trim()
            : '',
          taxSlabRate: Number.isFinite(Number(owner.taxSlabRate))
            ? Number(owner.taxSlabRate)
            : 0,
          aliases: Array.from(
            new Set(
              (owner.aliases || [])
                .map((alias) => String(alias || '').trim())
                .filter(Boolean),
            ),
          ),
        }
      })
      .filter(Boolean),
  )

const normalizeInstitutions = (institutions = []) =>
  dedupeByName(
    institutions
      .map((institution) => {
        if (typeof institution === 'string') {
          const name = institution.trim()
          return name
            ? {
                id: createMasterId(name),
                name,
                branches: [],
              }
            : null
        }

        const name = String(institution?.name || '').trim()
        if (!name) {
          return null
        }

        return {
          id: String(institution.id || createMasterId(name)).trim(),
          name,
          branches: normalizeNamedItems(institution.branches || []),
        }
      })
      .filter(Boolean),
  )

export const emptyMasterData = {
  owners: [],
  institutions: [],
  instrumentTypes: [],
}

export const normalizeMasterData = (masterData = {}) => ({
  owners: normalizeOwners(masterData.owners || []),
  institutions: normalizeInstitutions(masterData.institutions || []),
  instrumentTypes: normalizeNamedItems(masterData.instrumentTypes || []),
})

export const buildOwnerAliasLookup = (masterData = emptyMasterData) =>
  normalizeMasterData(masterData).owners.reduce((lookup, owner) => {
    lookup[normalizeText(owner.name)] = Array.from(
      new Set([
        normalizeText(owner.name),
        ...(owner.aliases || []).map((alias) => normalizeText(alias)).filter(Boolean),
      ]),
    )
    return lookup
  }, {})

export const findOwnerMasterRecord = (masterData = emptyMasterData, ownerName = '') => {
  const normalizedOwnerName = normalizeText(ownerName)
  if (!normalizedOwnerName) {
    return null
  }

  return normalizeMasterData(masterData).owners.find((owner) => {
    if (normalizeText(owner.name) === normalizedOwnerName) {
      return true
    }

    return (owner.aliases || []).some((alias) => normalizeText(alias) === normalizedOwnerName)
  }) || null
}
