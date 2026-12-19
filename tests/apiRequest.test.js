import assert from 'node:assert/strict'
import test from 'node:test'
import { requestJson } from '../src/features/deposits/depositModel.js'

test('requestJson logs safe failure context and includes the server request ID in errors', async () => {
  const originalFetch = globalThis.fetch
  const originalConsoleError = console.error
  const loggedErrors = []
  globalThis.fetch = async () => new Response(
    JSON.stringify({ message: 'Unexpected server error', requestId: 'request-123' }),
    { status: 500, headers: { 'Content-Type': 'application/json' } },
  )
  console.error = (...args) => loggedErrors.push(args)

  try {
    await assert.rejects(
      requestJson('/api/deposits/deposit-1/renew?ownerUserId=private-owner-id', { method: 'POST' }),
      (error) => {
        assert.equal(error.requestId, 'request-123')
        assert.equal(error.status, 500)
        assert.match(error.message, /Request ID: request-123/)
        return true
      },
    )
  } finally {
    globalThis.fetch = originalFetch
    console.error = originalConsoleError
  }

  assert.deepEqual(loggedErrors, [[
    'API request failed',
    {
      requestId: 'request-123',
      method: 'POST',
      path: '/api/deposits/deposit-1/renew',
      status: 500,
      message: 'Unexpected server error',
    },
  ]])
})
