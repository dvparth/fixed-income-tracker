import test from 'node:test'
import { z } from 'zod'
import { createRequestSchemas } from '../server/services/schemas.js'
import assert from 'node:assert/strict'
import { findOwnerMasterRecord, normalizeMasterData } from '../shared/masterData.js'

test('legacy owner records default to an incomplete Individual tax profile', () => {
  const masterData = normalizeMasterData({
    owners: [{ name: 'Mummy', ownerType: 'Parent', taxSlabRate: 0.2 }],
  })
  const owner = findOwnerMasterRecord(masterData, 'Mummy')

  assert.equal(owner.isHuf, false)
  assert.equal(owner.age, null)
  assert.equal(owner.residentialStatus, '')
  assert.equal(owner.ownerType, 'Parent')
})

test('HUF profile does not retain an age and keeps residential status separate', () => {
  const masterData = normalizeMasterData({
    owners: [{
      name: 'Family HUF',
      ownerType: 'HUF',
      isHuf: true,
      age: 54,
      residentialStatus: 'rnor',
    }],
  })
  const owner = findOwnerMasterRecord(masterData, 'Family HUF')

  assert.equal(owner.isHuf, true)
  assert.equal(owner.age, null)
  assert.equal(owner.residentialStatus, 'rnor')
})

test('Individual age and each supported residential status are normalized', () => {
  const masterData = normalizeMasterData({
    owners: [{
      name: 'Mummy',
      isHuf: false,
      age: 66,
      residentialStatus: 'non-resident',
    }],
  })
  const owner = findOwnerMasterRecord(masterData, 'Mummy')

  assert.equal(owner.isHuf, false)
  assert.equal(owner.age, 66)
  assert.equal(owner.residentialStatus, 'non-resident')
})

test('invalid Individual age and residential status remain incomplete', () => {
  const masterData = normalizeMasterData({
    owners: [{
      name: 'Dad',
      age: 121,
      residentialStatus: 'resident-ish',
    }],
  })
  const owner = findOwnerMasterRecord(masterData, 'Dad')

  assert.equal(owner.age, null)
  assert.equal(owner.residentialStatus, '')
})

test('an explicit No answer overrides a legacy HUF owner category', () => {
  const masterData = normalizeMasterData({
    owners: [{
      name: 'Converted owner',
      ownerType: 'HUF',
      isHuf: false,
      age: 42,
      residentialStatus: 'resident',
    }],
  })
  const owner = findOwnerMasterRecord(masterData, 'Converted owner')

  assert.equal(owner.isHuf, false)
  assert.equal(owner.age, 42)
})

const { ownerMasterSchema } = createRequestSchemas({ z })

test('owner master API schema validates HUF, age, and residential status fields', () => {
  assert.equal(ownerMasterSchema.safeParse({
    name: 'Family HUF', isHuf: true, age: null, residentialStatus: 'rnor',
  }).success, true)
  assert.equal(ownerMasterSchema.safeParse({
    name: 'Mummy', isHuf: false, age: 66, residentialStatus: 'resident',
  }).success, true)
  assert.equal(ownerMasterSchema.safeParse({
    name: 'Invalid age', isHuf: false, age: 121, residentialStatus: 'resident',
  }).success, false)
  assert.equal(ownerMasterSchema.safeParse({
    name: 'Invalid status', isHuf: false, age: 40, residentialStatus: 'resident-ish',
  }).success, false)
})
