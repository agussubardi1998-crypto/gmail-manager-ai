# Gmail Manager AI - Secure Backend

## Railway deployment
Deploy this folder/repository as a Node.js service. Start command: `npm start`.
Railway should provide `PORT` automatically.

Set these variables in Railway **Variables** (never commit secrets):
- `MCP_API_KEY` — long random API key
- `GOOGLE_CLIENT_ID` — OAuth client ID
- `GOOGLE_CLIENT_SECRET` — OAuth client secret
- `GOOGLE_REDIRECT_URI` — exact public Railway HTTPS URL ending `/oauth2callback`
- `GOOGLE_REFRESH_TOKEN` — set after OAuth

## OAuth flow
1. Deploy service and generate its public HTTPS domain.
2. In Google Cloud OAuth Client, add exact `GOOGLE_REDIRECT_URI` under Authorized redirect URIs.
3. Set Client ID, Client Secret, Redirect URI, and MCP_API_KEY in Railway Variables; redeploy.
4. Open `https://YOUR-DOMAIN/oauth-start`, follow the `auth_url`, approve Gmail access.
5. Callback page shows refresh token once. Copy directly into Railway Variables as `GOOGLE_REFRESH_TOKEN`; never share or screenshot it.
6. Redeploy service. Open `/health` to confirm configuration flags. Then test MCP connection.

OAuth tokens and authorization codes are never logged. Callback uses no-store headers.
`gmail_empty_spam` permanently deletes messages and requires the exact phrase `PERMANENTLY EMPTY SPAM`; use cautiously.

## MCP endpoint
POST `/mcp` with header `Authorization: Bearer YOUR_MCP_API_KEY`.
