import express from "express";
import { google } from "googleapis";
import { randomBytes } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const app = express();
app.use(express.json());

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
  if (!API_KEY || supplied !== API_KEY) {
    return res.status(401).json({ error: "Unauthorized. Provide valid Bearer API key." });
  }
  next();
}

app.get("/", (_req, res) => {
  res.type("text").send("Gmail AI Control MCP server is running. Configure credentials securely.");
});

app.get("/oauth-start", (_req, res) => {
  const state = randomBytes(24).toString("hex");
  const url = oauth2.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.readonly"]
  });
  res.json({ instructions: "Open the Google OAuth URL below, authorize the Gmail account, then copy the code from the redirect URL if callback is not configured.", auth_url: url, state });
});

app.get("/oauth2callback", async (req, res) => {
  try {
    const code = String(req.query.code || "");
    if (!code) return res.status(400).send("Missing OAuth code.");
    const { tokens } = await oauth2.getToken(code);
    res.type("text").send(
      "OAuth successful. Copy the refresh_token from the server logs or securely store it in your deployment environment. Do not share it publicly."
    );
    console.log("OAuth tokens received. Set GOOGLE_REFRESH_TOKEN securely in environment. Refresh token:", tokens.refresh_token || "(Google did not return a new refresh token; revoke access and authorize again with consent if needed)");
  } catch (e) {
    res.status(500).send("OAuth failed: " + e.message);
  }
});

function makeServer() {
  const server = new McpServer({ name: "gmail-ai-control", version: "1.0.0" });

  server.tool("gmail_search",
    "Search Gmail using Gmail query syntax. Returns message IDs, subjects, sender, date, and snippet.",
    { query: z.string().default("in:anywhere newer_than:30d"), max_results: z.number().int().min(1).max(100).default(20) },
    async ({ query, max_results }) => {
      const list = await gmail.users.messages.list({ userId: "me", q: query, maxResults: max_results });
      const messages = list.data.messages || [];
      const results = [];
      for (const item of messages) {
        const m = await gmail.users.messages.get({ userId: "me", id: item.id, format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date"] });
        const headers = m.data.payload?.headers || [];
        const get = (name) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
        results.push({ id: item.id, threadId: item.threadId, from: get("From"), to: get("To"), subject: get("Subject"), date: get("Date"), snippet: m.data.snippet || "", labels: m.data.labelIds || [] });
      }
      return { content: [{ type: "text", text: JSON.stringify({ query, count: results.length, messages: results }, null, 2) }] };
    });

  server.tool("gmail_read",
    "Read a Gmail message by its message ID, including decoded plain-text body when available.",
    { message_id: z.string() },
    async ({ message_id }) => {
      const m = await gmail.users.messages.get({ userId: "me", id: message_id, format: "full" });
      const headers = m.data.payload?.headers || [];
      const get = (name) => headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
      function decodePart(part) {
        if (!part) return "";
        let body = "";
        if (part.body?.data) body += Buffer.from(part.body.data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
        for (const child of (part.parts || [])) body += decodePart(child);
        return body;
      }
      const body = decodePart(m.data.payload);
      const result = { id: m.data.id, threadId: m.data.threadId, from: get("From"), to: get("To"), subject: get("Subject"), date: get("Date"), snippet: m.data.snippet, body_text: body.slice(0, 30000), labels: m.data.labelIds || [] };
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    });

  server.tool("gmail_move_to_trash",
    "Move one or more Gmail messages to Trash. This is reversible from Gmail Trash.",
    { message_ids: z.array(z.string()).min(1).max(100) },
    async ({ message_ids }) => {
      const outcomes = [];
      for (const id of message_ids) {
        try {
          await gmail.users.messages.trash({ userId: "me", id });
          outcomes.push({ id, status: "trashed" });
        } catch (e) {
          outcomes.push({ id, status: "error", message: e.message });
        }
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
    "Permanently delete all messages in Gmail Spam. This is irreversible. Must provide exact confirmation phrase.",
    { confirmation: z.string() },
    async ({ confirmation }) => {
      if (confirmation !== "PERMANENTLY EMPTY SPAM") {
        return { content: [{ type: "text", text: "Stopped: exact confirmation phrase required: PERMANENTLY EMPTY SPAM" }] };
      }
      const list = await gmail.users.messages.list({ userId: "me", q: "in:spam", maxResults: 500 });
      const ids = (list.data.messages || []).map(m => m.id);
      let deleted = 0;
      for (const id of ids) {
        await gmail.users.messages.delete({ userId: "me", id });
        deleted++;
      }
      return { content: [{ type: "text", text: `Permanently deleted ${deleted} Spam messages found in this batch. Run again if more remain.` }] };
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
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

app.listen(PORT, () => console.log(`Gmail AI Control MCP listening on port ${PORT}`));
