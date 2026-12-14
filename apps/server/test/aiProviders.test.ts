import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPaperForgeServer, ensureStarterProject } from "../src/server.ts";
import {
  buildProviderRequest,
  createDefaultAiSettings,
  fetchOllamaModels,
  loadAiSettings,
  normalizeOllamaBaseUrl,
  redactRequestHeaders,
  saveAiSettings,
  sendAiChat,
  type StorageLike,
} from "../../web/src/aiProviders.ts";

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

test("AI settings persist locally and tolerate throwing Storage", () => {
  const mem = new MemoryStorage();
  const s = createDefaultAiSettings();
  s.activeProvider = "gemini";
  s.models.gemini = "gemini-2.5-pro";
  s.apiKeys.gemini = "AIza-local-only";
  saveAiSettings(s, mem);

  const loaded = loadAiSettings(mem);
  assert.equal(loaded.activeProvider, "gemini");
  assert.equal(loaded.models.gemini, "gemini-2.5-pro");
  assert.equal(loaded.apiKeys.gemini, "AIza-local-only");

  const brokenStorage: StorageLike = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  assert.doesNotThrow(() => saveAiSettings(s, brokenStorage));
  const fallback = loadAiSettings(brokenStorage);
  assert.equal(fallback.activeProvider, "claude");
});

test("normalizeOllamaBaseUrl rejects remote hosts and embedded credentials", () => {
  assert.equal(normalizeOllamaBaseUrl("http://127.0.0.1:11434/"), "http://127.0.0.1:11434");
  assert.equal(normalizeOllamaBaseUrl("http://localhost:11435/api"), "http://localhost:11435");
  assert.throws(() => normalizeOllamaBaseUrl("https://api.example.com:11434"), /loopback/);
  assert.throws(() => normalizeOllamaBaseUrl("http://user:pass@127.0.0.1:11434"), /credentials/);
  assert.throws(() => normalizeOllamaBaseUrl("ftp://127.0.0.1:11434"), /http/);
});

test("redactRequestHeaders masks secret credentials for payload inspection", () => {
  const redacted = redactRequestHeaders({
    "content-type": "application/json",
    authorization: "Bearer sk-secret",
    "x-api-key": "sk-ant-secret",
    "x-goog-api-key": "AIza-secret",
  });
  assert.equal(redacted["content-type"], "application/json");
  assert.equal(redacted.authorization, "[LOCAL API KEY REDACTED]");
  assert.equal(redacted["x-api-key"], "[LOCAL API KEY REDACTED]");
  assert.equal(redacted["x-goog-api-key"], "[LOCAL API KEY REDACTED]");
});

test("sendAiChat supports Claude, OpenAI, Gemini, and Ollama via provider contracts", async () => {
  const base = createDefaultAiSettings();
  base.apiKeys.claude = "sk-ant-test";
  base.apiKeys.openai = "sk-openai-test";
  base.apiKeys.gemini = "AIza-gemini-test";

  // 1. Claude
  {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      seenBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({ model: "claude-sonnet-4-20250514", content: [{ type: "text", text: "Claude ready." }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    const res = await sendAiChat(
      { ...base, activeProvider: "claude" },
      [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Ping" },
      ],
      { fetchImpl: mockFetch }
    );
    assert.equal(seenUrl, "https://api.anthropic.com/v1/messages");
    assert.equal(seenHeaders["x-api-key"], "sk-ant-test");
    assert.equal(seenHeaders["anthropic-dangerous-direct-browser-access"], "true");
    assert.equal(seenBody.system, "Be brief.");
    assert.equal(res.text, "Claude ready.");
  }

  // 2. OpenAI
  {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({ model: "gpt-4o-mini", choices: [{ message: { content: "OpenAI ready." } }] }),
        { status: 200 }
      );
    }) as typeof fetch;

    const res = await sendAiChat(
      { ...base, activeProvider: "openai" },
      [{ role: "user", content: "Ping" }],
      { fetchImpl: mockFetch }
    );
    assert.equal(seenUrl, "https://api.openai.com/v1/chat/completions");
    assert.equal(seenHeaders.authorization, "Bearer sk-openai-test");
    assert.equal(res.text, "OpenAI ready.");
  }

  // 3. Gemini (API key kept in header, not query URL)
  {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = (init?.headers ?? {}) as Record<string, string>;
      seenBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          modelVersion: "gemini-2.5-flash",
          candidates: [{ content: { parts: [{ text: "Gemini ready." }] } }],
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const res = await sendAiChat(
      { ...base, activeProvider: "gemini" },
      [
        { role: "system", content: "Sys prompt" },
        { role: "user", content: "Ping" },
      ],
      { fetchImpl: mockFetch }
    );
    assert(seenUrl.startsWith("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"));
    assert(!seenUrl.includes("AIza-gemini-test"));
    assert.equal(seenHeaders["x-goog-api-key"], "AIza-gemini-test");
    assert(Boolean(seenBody.systemInstruction));
    assert.equal(res.text, "Gemini ready.");
  }

  // 4. Ollama direct + CORS fallback
  {
    const corsForbiddenFetch = (async () => new Response("Forbidden", { status: 403 })) as typeof fetch;
    const res = await sendAiChat(
      { ...base, activeProvider: "ollama" },
      [{ role: "user", content: "Ping" }],
      {
        fetchImpl: corsForbiddenFetch,
        ollamaProxyChat: async ({ model }) => ({
          model,
          message: { role: "assistant", content: "Ollama via loopback bridge." },
        }),
      }
    );
    assert.equal(res.provider, "ollama");
    assert.equal(res.transport, "local-ollama-bridge");
    assert.equal(res.text, "Ollama via loopback bridge.");
  }

  // Missing API key errors cleanly before issuing requests
  const emptyKeys = createDefaultAiSettings();
  assert.throws(() => buildProviderRequest(emptyKeys, [{ role: "user", content: "hi" }]), /API key/);
});

test("fetchOllamaModels lists models directly or through bridge fallback", async () => {
  const okFetch = (async () =>
    new Response(JSON.stringify({ models: [{ name: "llama3.2" }, { name: "qwen2.5:7b" }] }), {
      status: 200,
    })) as typeof fetch;
  assert.deepEqual(await fetchOllamaModels("http://127.0.0.1:11434", { fetchImpl: okFetch }), [
    "llama3.2",
    "qwen2.5:7b",
  ]);
});

test("Server keyless Ollama bridge blocks API keys and remote SSRF URLs while relaying local Ollama", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-ollama-ws-"));
  const mockOllama = http.createServer((req, res) => {
    if (req.url === "/api/tags" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "llama3.2" }] }));
      return;
    }
    if (req.url === "/api/chat" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ model: "llama3.2", message: { role: "assistant", content: "Local pong" } }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => mockOllama.listen(0, "127.0.0.1", resolve));
  const ollamaAddr = mockOllama.address();
  assert(ollamaAddr && typeof ollamaAddr === "object");
  const mockOllamaUrl = `http://127.0.0.1:${ollamaAddr.port}`;

  const srv = createPaperForgeServer({ projectRoot: ws });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const srvAddr = srv.address();
  assert(srvAddr && typeof srvAddr === "object");
  const base = `http://127.0.0.1:${srvAddr.port}`;

  try {
    await ensureStarterProject(ws);

    // Reject API keys ever touching PaperForge server
    const keyReject = await fetch(`${base}/api/ai/ollama/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: mockOllamaUrl, apiKey: "sk-should-fail", model: "llama3.2", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(keyReject.status, 400);

    // Reject non-loopback targets
    const ssrfReject = await fetch(`${base}/api/ai/ollama/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: "https://remote.example.com:11434" }),
    });
    assert.equal(ssrfReject.status, 400);

    // Forward local Ollama tags & chat cleanly
    const tagsRes = await fetch(`${base}/api/ai/ollama/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl: mockOllamaUrl }),
    });
    assert.equal(tagsRes.status, 200);
    assert.deepEqual(await tagsRes.json(), { models: ["llama3.2"] });

    const chatRes = await fetch(`${base}/api/ai/ollama/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseUrl: mockOllamaUrl,
        model: "llama3.2",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatJson = (await chatRes.json()) as { message: { content: string } };
    assert.equal(chatJson.message.content, "Local pong");
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
    await new Promise<void>((resolve, reject) => mockOllama.close((e) => (e ? reject(e) : resolve())));
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
