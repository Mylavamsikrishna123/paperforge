export type AiProviderId = "claude" | "openai" | "gemini" | "ollama";

export interface AiChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface AiProviderDefinition {
  id: AiProviderId;
  label: string;
  requiresKey: boolean;
  defaultModel: string;
  presetModels: string[];
  keyPlaceholder?: string;
  endpointLabel: string;
}

export interface AiSettings {
  activeProvider: AiProviderId;
  models: Record<AiProviderId, string>;
  apiKeys: {
    claude: string;
    openai: string;
    gemini: string;
  };
  ollamaBaseUrl: string;
}

export interface ProviderHttpRequest {
  provider: AiProviderId;
  model: string;
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

export interface AiChatResult {
  provider: AiProviderId;
  model: string;
  text: string;
  durationMs: number;
  transport: "direct" | "local-ollama-bridge";
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const AI_SETTINGS_STORAGE_KEY = "paperforge.ai.settings";
export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

export const AI_PROVIDERS: Record<AiProviderId, AiProviderDefinition> = {
  claude: {
    id: "claude",
    label: "Claude (Anthropic)",
    requiresKey: true,
    defaultModel: "claude-sonnet-4-20250514",
    presetModels: ["claude-sonnet-4-20250514", "claude-3-5-haiku-latest", "claude-opus-4-20250514"],
    keyPlaceholder: "sk-ant-...",
    endpointLabel: "https://api.anthropic.com/v1/messages",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    requiresKey: true,
    defaultModel: "gpt-4o-mini",
    presetModels: ["gpt-4o-mini", "gpt-4o", "o3-mini"],
    keyPlaceholder: "sk-...",
    endpointLabel: "https://api.openai.com/v1/chat/completions",
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    requiresKey: true,
    defaultModel: "gemini-2.5-flash",
    presetModels: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    keyPlaceholder: "AIza...",
    endpointLabel: "https://generativelanguage.googleapis.com/v1beta",
  },
  ollama: {
    id: "ollama",
    label: "Ollama (Local)",
    requiresKey: false,
    defaultModel: "llama3.2",
    presetModels: ["llama3.2", "qwen2.5:7b", "mistral"],
    endpointLabel: "http://127.0.0.1:11434/api/chat",
  },
};

export const AI_PROVIDER_ORDER: AiProviderId[] = ["claude", "openai", "gemini", "ollama"];

export function createDefaultAiSettings(): AiSettings {
  return {
    activeProvider: "claude",
    models: {
      claude: AI_PROVIDERS.claude.defaultModel,
      openai: AI_PROVIDERS.openai.defaultModel,
      gemini: AI_PROVIDERS.gemini.defaultModel,
      ollama: AI_PROVIDERS.ollama.defaultModel,
    },
    apiKeys: {
      claude: "",
      openai: "",
      gemini: "",
    },
    ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
  };
}

/**
 * Validates that an Ollama endpoint targets strictly local loopback (preventing SSRF or remote key forwarding).
 */
export function normalizeOllamaBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim() || DEFAULT_OLLAMA_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Ollama URL must be a valid http://127.0.0.1:11434 or http://localhost:11434 address.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Ollama URL must use http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Ollama URL must not include credentials.");
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new Error("Ollama URL must point to a local loopback host (localhost or 127.0.0.1).");
  }
  return `${parsed.protocol}//${parsed.host}`;
}

function getBrowserStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

function isProviderId(value: unknown): value is AiProviderId {
  return value === "claude" || value === "openai" || value === "gemini" || value === "ollama";
}

export function loadAiSettings(storage?: StorageLike): AiSettings {
  const defaults = createDefaultAiSettings();
  const store = getBrowserStorage(storage);
  if (!store) return defaults;

  try {
    const raw = store.getItem(AI_SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AiSettings>;

    const activeProvider = isProviderId(parsed.activeProvider) ? parsed.activeProvider : defaults.activeProvider;
    const models: Record<AiProviderId, string> = {
      claude:
        typeof parsed.models?.claude === "string" && parsed.models.claude.trim()
          ? parsed.models.claude.trim()
          : defaults.models.claude,
      openai:
        typeof parsed.models?.openai === "string" && parsed.models.openai.trim()
          ? parsed.models.openai.trim()
          : defaults.models.openai,
      gemini:
        typeof parsed.models?.gemini === "string" && parsed.models.gemini.trim()
          ? parsed.models.gemini.trim()
          : defaults.models.gemini,
      ollama:
        typeof parsed.models?.ollama === "string" && parsed.models.ollama.trim()
          ? parsed.models.ollama.trim()
          : defaults.models.ollama,
    };

    const apiKeys = {
      claude: typeof parsed.apiKeys?.claude === "string" ? parsed.apiKeys.claude : "",
      openai: typeof parsed.apiKeys?.openai === "string" ? parsed.apiKeys.openai : "",
      gemini: typeof parsed.apiKeys?.gemini === "string" ? parsed.apiKeys.gemini : "",
    };

    let ollamaBaseUrl = defaults.ollamaBaseUrl;
    if (typeof parsed.ollamaBaseUrl === "string" && parsed.ollamaBaseUrl.trim()) {
      try {
        ollamaBaseUrl = normalizeOllamaBaseUrl(parsed.ollamaBaseUrl);
      } catch {
        ollamaBaseUrl = defaults.ollamaBaseUrl;
      }
    }

    return { activeProvider, models, apiKeys, ollamaBaseUrl };
  } catch {
    return defaults;
  }
}

export function saveAiSettings(settings: AiSettings, storage?: StorageLike): void {
  const store = getBrowserStorage(storage);
  if (!store) return;
  try {
    store.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore localStorage quota / private-browsing failures
  }
}

/**
 * Returns request headers with secret API keys masked for safe UI inspection.
 */
export function redactRequestHeaders(headers: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === "authorization" || lower === "x-api-key" || lower === "x-goog-api-key") {
      masked[key] = value ? "[LOCAL API KEY REDACTED]" : "";
    } else {
      masked[key] = value;
    }
  }
  return masked;
}

export function buildProviderRequest(
  settings: AiSettings,
  messages: AiChatMessage[],
  modelOverride?: string
): ProviderHttpRequest {
  const provider = settings.activeProvider;
  const meta = AI_PROVIDERS[provider];
  const model = (modelOverride ?? settings.models[provider] ?? "").trim() || meta.defaultModel;

  if (messages.length === 0) {
    throw new Error("Prompt cannot be empty.");
  }

  if (provider === "claude") {
    const apiKey = settings.apiKeys.claude.trim();
    if (!apiKey) throw new Error("Enter your Claude (Anthropic) API key in AI Settings.");
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n")
      .trim();
    const chatMessages = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const body: Record<string, unknown> = {
      model,
      max_tokens: 1024,
      messages: chatMessages,
    };
    if (systemText) {
      body.system = systemText;
    }

    return {
      provider,
      model,
      url: "https://api.anthropic.com/v1/messages",
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body,
    };
  }

  if (provider === "openai") {
    const apiKey = settings.apiKeys.openai.trim();
    if (!apiKey) throw new Error("Enter your OpenAI API key in AI Settings.");
    return {
      provider,
      model,
      url: "https://api.openai.com/v1/chat/completions",
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: {
        model,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
      },
    };
  }

  if (provider === "gemini") {
    const apiKey = settings.apiKeys.gemini.trim();
    if (!apiKey) throw new Error("Enter your Google Gemini API key in AI Settings.");
    const systemText = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n")
      .trim();
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    const body: Record<string, unknown> = { contents };
    if (systemText) {
      body.systemInstruction = { parts: [{ text: systemText }] };
    }

    return {
      provider,
      model,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body,
    };
  }

  const baseUrl = normalizeOllamaBaseUrl(settings.ollamaBaseUrl);
  return {
    provider: "ollama",
    model,
    url: `${baseUrl}/api/chat`,
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: {
      model,
      stream: false,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
    },
  };
}

export function extractErrorMessage(payload: unknown, fallbackStatus?: number): string {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error.trim();
    }
    if (record.error && typeof record.error === "object") {
      const nested = (record.error as Record<string, unknown>).message;
      if (typeof nested === "string" && nested.trim()) {
        return nested.trim();
      }
    }
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
  }
  return fallbackStatus ? `Provider request failed (HTTP ${fallbackStatus})` : "Provider returned an unexpected response.";
}

export function parseProviderResponse(provider: AiProviderId, payload: unknown, fallbackModel: string): {
  text: string;
  model: string;
} {
  if (!payload || typeof payload !== "object") {
    throw new Error(`${AI_PROVIDERS[provider].label} returned an empty response.`);
  }
  const record = payload as Record<string, unknown>;

  if (provider === "claude") {
    const blocks = Array.isArray(record.content) ? record.content : [];
    const text = blocks
      .map((item) => {
        if (item && typeof item === "object" && (item as Record<string, unknown>).type === "text") {
          const val = (item as Record<string, unknown>).text;
          return typeof val === "string" ? val : "";
        }
        return "";
      })
      .join("")
      .trim();
    if (!text) throw new Error("Claude response contained no text content.");
    return {
      text,
      model: typeof record.model === "string" ? record.model : fallbackModel,
    };
  }

  if (provider === "openai") {
    const choices = Array.isArray(record.choices) ? record.choices : [];
    const first = choices[0] && typeof choices[0] === "object" ? (choices[0] as Record<string, unknown>) : null;
    const msg = first?.message && typeof first.message === "object" ? (first.message as Record<string, unknown>) : null;
    const text = typeof msg?.content === "string" ? msg.content.trim() : "";
    if (!text) throw new Error("OpenAI response contained no assistant text.");
    return {
      text,
      model: typeof record.model === "string" ? record.model : fallbackModel,
    };
  }

  if (provider === "gemini") {
    const candidates = Array.isArray(record.candidates) ? record.candidates : [];
    const first =
      candidates[0] && typeof candidates[0] === "object" ? (candidates[0] as Record<string, unknown>) : null;
    const content =
      first?.content && typeof first.content === "object" ? (first.content as Record<string, unknown>) : null;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const text = parts
      .map((part) => (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string"
        ? String((part as Record<string, unknown>).text)
        : ""))
      .join("")
      .trim();
    if (!text) throw new Error("Gemini response contained no candidate text.");
    return {
      text,
      model: typeof record.modelVersion === "string" ? record.modelVersion : fallbackModel,
    };
  }

  const msg = record.message && typeof record.message === "object" ? (record.message as Record<string, unknown>) : null;
  const text = typeof msg?.content === "string"
    ? msg.content.trim()
    : typeof record.response === "string"
      ? record.response.trim()
      : "";
  if (!text) throw new Error("Ollama response contained no message content.");
  return {
    text,
    model: typeof record.model === "string" ? record.model : fallbackModel,
  };
}

export interface SendAiChatOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  modelOverride?: string;
  ollamaProxyChat?: (args: { baseUrl: string; model: string; messages: AiChatMessage[]; signal?: AbortSignal }) => Promise<unknown>;
}

/**
 * Sends a chat request directly to the configured cloud provider from the client,
 * or to local Ollama (falling back to PaperForge's keyless loopback Ollama bridge if browser CORS blocks it).
 */
export async function sendAiChat(
  settings: AiSettings,
  messages: AiChatMessage[],
  options: SendAiChatOptions = {}
): Promise<AiChatResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const req = buildProviderRequest(settings, messages, options.modelOverride);
  const started = Date.now();

  try {
    const response = await fetchFn(req.url, {
      method: req.method,
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: options.signal,
    });
    const rawBody = await response.text();
    let parsedJson: unknown = null;
    try {
      parsedJson = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsedJson = null;
    }

    if (!response.ok) {
      // Stock Windows Ollama rejects Origin unless OLLAMA_ORIGINS is set; retry via keyless local bridge.
      if (req.provider === "ollama" && response.status === 403 && options.ollamaProxyChat) {
        const proxyPayload = await options.ollamaProxyChat({
          baseUrl: normalizeOllamaBaseUrl(settings.ollamaBaseUrl),
          model: req.model,
          messages,
          signal: options.signal,
        });
        const parsed = parseProviderResponse("ollama", proxyPayload, req.model);
        return {
          provider: "ollama",
          model: parsed.model,
          text: parsed.text,
          durationMs: Date.now() - started,
          transport: "local-ollama-bridge",
        };
      }
      throw new Error(extractErrorMessage(parsedJson, response.status));
    }

    const parsed = parseProviderResponse(req.provider, parsedJson, req.model);
    return {
      provider: req.provider,
      model: parsed.model,
      text: parsed.text,
      durationMs: Date.now() - started,
      transport: "direct",
    };
  } catch (err) {
    if (req.provider === "ollama" && options.ollamaProxyChat && !(err instanceof DOMException && err.name === "AbortError")) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/fetch|network|cors|failed to fetch/i.test(msg)) {
        const proxyPayload = await options.ollamaProxyChat({
          baseUrl: normalizeOllamaBaseUrl(settings.ollamaBaseUrl),
          model: req.model,
          messages,
          signal: options.signal,
        });
        const parsed = parseProviderResponse("ollama", proxyPayload, req.model);
        return {
          provider: "ollama",
          model: parsed.model,
          text: parsed.text,
          durationMs: Date.now() - started,
          transport: "local-ollama-bridge",
        };
      }
    }
    throw err;
  }
}

export async function fetchOllamaModels(
  ollamaBaseUrl: string,
  options: {
    fetchImpl?: typeof fetch;
    ollamaProxyTags?: (baseUrl: string) => Promise<string[]>;
  } = {}
): Promise<string[]> {
  const baseUrl = normalizeOllamaBaseUrl(ollamaBaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(`${baseUrl}/api/tags`);
    if (!res.ok) {
      if (res.status === 403 && options.ollamaProxyTags) {
        return options.ollamaProxyTags(baseUrl);
      }
      throw new Error(`Ollama returned HTTP ${res.status}`);
    }
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    return (data.models ?? [])
      .map((m) => (typeof m.name === "string" ? m.name.trim() : ""))
      .filter(Boolean);
  } catch (err) {
    if (options.ollamaProxyTags) {
      return options.ollamaProxyTags(baseUrl);
    }
    throw err;
  }
}
