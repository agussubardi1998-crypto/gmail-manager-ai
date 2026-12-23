# Gmail AI Control — MCP backend (starter)

This ZIP contains source code for a small MCP server that can let an MCP-compatible client use Gmail tools.

## What it can do
- Search Gmail with Gmail search syntax
- Read a message by ID
- Move selected messages to Trash (recoverable from Gmail Trash)
- Show counts for key Gmail labels
- Permanently empty Spam, only after exact confirmation phrase

## Important
This is backend source code, **not an Android APK**, and it does **not automatically connect this ChatGPT conversation to Gmail**. It must be deployed to a secure HTTPS host and then configured in a ChatGPT/client that supports custom MCP servers. Custom MCP availability and setup vary by account/workspace.

## Setup overview
1. Install Node.js 20 or newer on a computer/server.
2. Extract this ZIP and run `npm install`.
3. Copy `.env.example` to `.env`.
4. Fill in the Google OAuth Client ID, Client Secret, redirect URL, refresh token, and a long random MCP API key.
5. In Google Cloud Console, enable Gmail API and configure OAuth consent. Add your account as a test user if the app is in Testing.
6. Deploy the server behind HTTPS. Do not expose it over plain HTTP on the public internet.
7. Configure your MCP-compatible client with the server URL `/mcp` and header `Authorization: Bearer YOUR_MCP_API_KEY`.

## OAuth warning
- Never put OAuth Client Secret, Refresh Token, or MCP API key in GitHub Pages, frontend JavaScript, screenshots, or a public repository.
- Use deployment environment secrets or a private `.env` file.
- The included `/oauth-start` endpoint shows an authorization URL, but the callback logs the refresh token to the server console. Use this only in a private development environment and secure the logs. For production, implement a protected token storage flow.
- If a Client Secret was exposed publicly, rotate it in Google Cloud Console.

## Safety
- `gmail_move_to_trash` moves messages to Trash rather than permanently deleting them.
- `gmail_empty_spam` permanently deletes Spam messages. It requires the exact phrase `PERMANENTLY EMPTY SPAM`. Use carefully.
- The server requires a bearer API key for `/mcp`.

## Files
- `server.js` — MCP server and Gmail tools
- `package.json` — dependencies and start script
- `.env.example` — environment variable template (no real credentials)
