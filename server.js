import express from "express";
import { google } from "googleapis";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const app = express();
app.use(express.json({ limit: "1mb" }));

const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.MCP_API_KEY;
const oauth2 = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI
);

if (process.env.GOOGLE_REFRESH_TOKEN) {
  oauth2.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
}
const gmail = google.gmail({ version: "v1", auth: oauth2 });

function requireKey(req, res, next) {
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!API_KEY || supplied.length !== API_KEY.length ||
      !timingSafeEqual(Buffer.from(supplied), Buffer.from(API_KEY))) {
    return res.status(401).json({ error: "Unauthorized. Provide valid Bearer API key." });
  }
  next();
}

app.get("/", (_req, res) => {
  res.type("text").send("Gmail AI Control MCP server is running.");
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", oauthConfigured: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI), refreshTokenConfigured: Boolean(process.env.GOOGLE_REFRESH_TOKEN), apiKeyConfigured: Boolean(API_KEY) });
});

app.get("/oauth-start", (_req, res) => {
  const url = oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.readonly"]
  });
  res.set("Cache-Control", "no-store");
  res.json({ auth_url: url, instructions: "Open auth_url, authorize your Gmail account, then the callback page will display the refresh token once. Copy it directly to Railway Variables; never share it in chat." });
});

app.get("/oauth2callback", async (req, res) => {
  try {
    const code = String(req.query.code || "");
    if (!code) return res.status(400).send("Missing OAuth code.");
    const { tokens } = await oauth2.getToken(code);
    res.set("Cache-Control", "no-store, max-age=0");
    res.set("Pragma", "no-cache");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Content-Type-Options", "nosniff");
    if (!tokens.refresh_token) {
      return res.type("text").send("Authorization completed, but Google did not return a refresh token. Revoke the app access in Google Account and authorize again.");
    }
    // Important: never log OAuth tokens or authorization codes.
    res.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><title>OAuth done</title></head><body style="font:16px sans-serif;max-width:720px;margin:40px auto;padding:20px"><h2>OAuth Gmail berhasil</h2><p>Salin token langsung ke Railway Variables sebagai <b>GOOGLE_REFRESH_TOKEN</b>. Jangan kirim token ke chat, screenshot, atau GitHub. Setelah menyimpan, tutup halaman ini.</p><textarea readonly style="width:100%;height:120px" onclick="this.select()">${tokens.refresh_token}</textarea><p>Server tidak mencetak token ke log. Tutup halaman setelah disalin.</p></body></html>`);
  } catch (_e) {
    res.status(500).type("text").send("OAuth failed. Check deployment logs for general server errors; credentials are not logged.");
  }
});

function makeServer() {
  const server = new McpServer({ name: "gmail-ai-control", version: "1.1.0" });

  server.tool("gmail_search",
    "Search Gmail using Gmail query syntax. Returns message IDs, subjects, sender, date, and snippet.",
    { query: z.string().default("in:anywhere newer_than:30d"), max_results: z.number().int().min(1).max(100).default(20) },
    async ({ query, max_results }) => {
      const list = await gmail.users.messages.list({ userId: "me", q: query, maxResults: max_results });
      const results = [];
      for (const item of (list.data.messages || [])) {
        const m = await gmail.users.messages.get({ userId: "me", id: item.id, format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date"] });
        const headers = m.data.payload?.headers || [];
        const get = (name) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
        results.push({ id: item.id, threadId: item.threadId, from: get("From"), to: get("To"), subject: get("Subject"), date: get("Date"), snippet: m.data.snippet || "", labels: m.data.labelIds || [] });
      }
      return { content: [{ type: "text", text: JSON.stringify({ query, count: results.length, messages: results }, null, 2) }] };
    });

  server.tool("gmail_read",
    "Read a Gmail message by its message ID, including decoded body text when available.",
    { message_id: z.string() },
    async ({ message_id }) => {
      const m = await gmail.users.messages.get({ userId: "me", id: message_id, format: "full" });
      const headers = m.data.payload?.headers || [];
      const get = (name) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
      function decodePart(part) {
        if (!part) return "";
        let body = "";
        if (part.mimeType === "text/plain" && part.body?.data) body += Buffer.from(part.body.data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
        for (const child of (part.parts || [])) body += decodePart(child);
        return body;
      }
      const result = { id: m.data.id, threadId: m.data.threadId, from: get("From"), to: get("To"), subject: get("Subject"), date: get("Date"), snippet: m.data.snippet, body_text: decodePart(m.data.payload).slice(0, 30000), labels: m.data.labelIds || [] };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    });

  server.tool("gmail_move_to_trash",
    "Move one or more Gmail messages to Trash. Reversible from Gmail Trash.",
    { message_ids: z.array(z.string()).min(1).max(100) },
    async ({ message_ids }) => {
      const outcomes = [];
      for (const id of message_ids) {
        try { await gmail.users.messages.trash({ userId: "me", id }); outcomes.push({ id, status: "trashed" }); }
        catch (e) { outcomes.push({ id, status: "error", message: String(e.message).slice(0, 300) }); }
      }
      return { content: [{ type: "text", text: JSON.stringify(outcomes, null, 2) }] };
    });

  server.tool("gmail_label_counts",
    "Get counts for Gmail inbox, spam, trash, sent, and all mail labels.",
    {},
    async () => {
      const labels = await gmail.users.labels.list({ userId: "me" });
      const result = [];
      for (const label of (labels.data.labels || [])) {
        if (["INBOX", "SPAM", "TRASH", "SENT", "ALL_MAIL"].includes(label.id)) {
          try {
            const details = await gmail.users.labels.get({ userId: "me", id: label.id });
            result.push({ id: label.id, name: label.name, messagesTotal: details.data.messagesTotal, messagesUnread: details.data.messagesUnread });
          } catch {}
        }
      }
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    });

  server.tool("gmail_empty_spam",
    "Permanently delete all messages in Gmail Spam. Irreversible; exact confirmation phrase required.",
    { confirmation: z.string() },
    async ({ confirmation }) => {
      if (confirmation !== "PERMANENTLY EMPTY SPAM") return { content: [{ type: "text", text: "Stopped: exact confirmation phrase required: PERMANENTLY EMPTY SPAM" }] };
      const list = await gmail.users.messages.list({ userId: "me", q: "in:spam", maxResults: 500 });
      let deleted = 0;
      for (const item of (list.data.messages || [])) { await gmail.users.messages.delete({ userId: "me", id: item.id }); deleted++; }
      return { content: [{ type: "text", text: `Permanently deleted ${deleted} Spam messages in this batch. Run again if more remain.` }] };
    });

  return server;
}

app.post("/mcp", requireKey, async (req, res) => {
  try {
    const server = makeServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => transport.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (_e) {
    if (!res.headersSent) res.status(500).json({ error: "MCP request failed. Check server configuration." });
  }
});

app.listen(PORT, () => console.log(`Gmail AI Control MCP listening on port ${PORT}`));
