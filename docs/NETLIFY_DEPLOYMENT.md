# Netlify deployment

YieldFlow serves its frontend as a Vite static site and its existing Express API through a Netlify Function.

## API routing

- `netlify/functions/api.js` imports the existing Express app from `server/index.js`.
- The function uses `serverless-http`; API routes remain defined once in the existing server route modules.
- `netlify.toml` rewrites `/api/*` to the function before the SPA fallback.
- The function opens or reuses the MongoDB connection before passing the request to Express.

## Required Netlify runtime environment variables

Configure these under the Netlify site's environment variables with the **Functions** scope (and redeploy after changing them):

| Variable | Requirement |
| --- | --- |
| `SERVER_MONGO_URI` | MongoDB connection string used by the API |
| `SERVER_GOOGLE_CLIENT_ID` | Same Google OAuth client ID used by the existing backend |
| `SERVER_SESSION_SECRET` | Secret of at least 32 characters |
| `SERVER_ALLOWED_ORIGINS` | Comma-separated allowed origins; include `https://getyieldflow.netlify.app` and any production custom domain |
| `SERVER_COOKIE_SECURE` | Must be `true` in production |
| `SERVER_TRUST_PROXY` | Set to `true` so Express uses Netlify's forwarded client IP for rate limiting |

Do not put server secrets in `VITE_*` variables or in `netlify.toml`. Netlify build-time variables in `netlify.toml` are not runtime function secrets.

The function sets `SERVER_DISABLE_START=true` before importing the Express app. This prevents the traditional `app.listen()` startup path and skips local dotenv loading; Netlify-injected runtime variables are used instead.

## Verification

After deploying, check:

- `GET https://getyieldflow.netlify.app/api/health` (or the existing health route) returns the API health response.
- An unauthenticated request to a protected endpoint returns the API's expected authentication response rather than Netlify's static-site 404.
- An authenticated tax-calculation request reaches the existing Express route.

A 401/403 from the API is evidence that routing reached Express; it is not evidence that the user's tax calculation succeeded. A database or environment configuration problem will need to be diagnosed from Netlify Function logs.
