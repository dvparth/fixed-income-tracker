// Netlify runs this function instead of starting a long-lived Express listener.
process.env.SERVER_DISABLE_START = 'true'

const [{ default: app }, { default: serverless }, { default: mongoose }, { connectDatabase }] =
  await Promise.all([
    import('../../server/index.js'),
    import('serverless-http'),
    import('mongoose'),
  ])

const expressHandler = serverless(app)
let databaseConnectionPromise

const ensureDatabaseConnection = async () => {
  if (mongoose.connection.readyState === 1) {
    return
  }

  if (mongoose.connection.readyState === 2) {
    await mongoose.connection.asPromise()
    return
  }

  if (!databaseConnectionPromise) {
    databaseConnectionPromise = connectDatabase().catch((error) => {
      databaseConnectionPromise = null
      throw error
    })
  }

  await databaseConnectionPromise
}

export const handler = async (event, context) => {
  await ensureDatabaseConnection()
  return expressHandler(event, context)
}
