import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_ACCOUNTING_BASIS,
  getTaxProfileValidationMessage,
  isTaxCalculationButtonDisabled,
} from '../src/features/tax/taxCalculationConfig.js'

test('accrual is the default accounting basis', () => {
  assert.equal(DEFAULT_ACCOUNTING_BASIS, 'accrual')
})

test('tax profile validation distinguishes incomplete, HUF, and unsupported residence profiles', () => {
  assert.match(getTaxProfileValidationMessage(null), /Complete this owner’s tax profile/)
  assert.match(getTaxProfileValidationMessage({
    isHuf: false, age: null, residentialStatus: 'resident',
  }), /Complete this owner’s tax profile/)
  assert.match(getTaxProfileValidationMessage({
    isHuf: true, age: null, residentialStatus: 'resident',
  }), /HUF tax calculation is not available/)
  assert.match(getTaxProfileValidationMessage({
    isHuf: false, age: 66, residentialStatus: 'rnor',
  }), /Resident Individuals only/)
  assert.match(getTaxProfileValidationMessage({
    isHuf: false, age: 66, residentialStatus: 'non-resident',
  }), /Resident Individuals only/)
  assert.equal(getTaxProfileValidationMessage({
    isHuf: false, age: 66, residentialStatus: 'resident',
  }), '')
})

test('calculate button remains available for profile validation once an owner is selected', () => {
  assert.equal(isTaxCalculationButtonDisabled(false, 'Mummy'), false)
  assert.equal(isTaxCalculationButtonDisabled(false, ''), true)
  assert.equal(isTaxCalculationButtonDisabled(true, 'Mummy'), true)
})
