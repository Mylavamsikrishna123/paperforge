import { useMemo, useState, type FormEvent } from "react";
import {
  AI_PROVIDERS,
  AI_PROVIDER_ORDER,
  buildProviderRequest,
  fetchOllamaModels,
  redactRequestHeaders,
  sendAiChat,
  type AiChatMessage,
  type AiChatResult,
  type AiProviderId,
  type AiSettings,
} from "../aiProviders";
import { chatOllamaBridge, fetchOllamaTagsBridge } from "../api";

export interface AiSettingsModalProps {
  open: boolean;
  settings: AiSettings;
  onChangeSettings: (next: AiSettings) => void;
  onClose: () => void;
}

const DEFAULT_TEST_PROMPT =
  "Reply in one concise sentence confirming the active model and that LaTeX editing assistance is ready.";

/**
 * Configures local BYOK provider keys (Claude, OpenAI, Gemini) and local Ollama models,
 * plus an inline test-prompt runner with redacted payload inspection.
 */
export function AiSettingsModal({ open, settings, onChangeSettings, onClose }: AiSettingsModalProps) {
  const [revealKey, setRevealKey] = useState(false);
  const [testPrompt, setTestPrompt] = useState(DEFAULT_TEST_PROMPT);
  const [showPayloadPreview, setShowPayloadPreview] = useState(false);
  const [runningTest, setRunningTest] = useState(false);
  const [testResult, setTestResult] = useState<AiChatResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [loadingOllamaModels, setLoadingOllamaModels] = useState(false);

  const provider = settings.activeProvider;
  const meta = AI_PROVIDERS[provider];
  const currentModel = settings.models[provider] || meta.defaultModel;
  const currentKey = provider === "ollama" ? "" : settings.apiKeys[provider];

  const availableModels = useMemo(() => {
    const base = provider === "ollama" && ollamaModels.length > 0 ? [...ollamaModels, ...meta.presetModels] : meta.presetModels;
    const dedup = Array.from(new Set([currentModel, ...base].filter(Boolean)));
    return dedup;
  }, [provider, ollamaModels, meta.presetModels, currentModel]);

  const payloadPreview = useMemo(() => {
    const messages: AiChatMessage[] = [
      { role: "system", content: "You are a concise scientific LaTeX writing assistant inside PaperForge." },
      { role: "user", content: testPrompt.trim() || DEFAULT_TEST_PROMPT },
    ];
    try {
      const req = buildProviderRequest(settings, messages);
      return JSON.stringify(
        {
          url: req.url,
          headers: redactRequestHeaders(req.headers),
          body: req.body,
        },
        null,
        2
      );
    } catch (err) {
      return JSON.stringify(
        {
          provider,
          model: currentModel,
          messages,
          note: err instanceof Error ? err.message : "Enter credentials to preview full HTTP request.",
        },
        null,
        2
      );
    }
  }, [settings, testPrompt, provider, currentModel]);

  if (!open) return null;

  function selectProvider(nextProvider: AiProviderId) {
    setRevealKey(false);
    setTestResult(null);
    setTestError(null);
    onChangeSettings({
      ...settings,
      activeProvider: nextProvider,
    });
  }

  function updateModel(model: string) {
    onChangeSettings({
      ...settings,
      models: {
        ...settings.models,
        [provider]: model,
      },
    });
  }

  function updateApiKey(value: string) {
    if (provider === "ollama") return;
    onChangeSettings({
      ...settings,
      apiKeys: {
        ...settings.apiKeys,
        [provider]: value,
      },
    });
  }

  async function handleRefreshOllama() {
    setLoadingOllamaModels(true);
    setTestError(null);
    try {
      const models = await fetchOllamaModels(settings.ollamaBaseUrl, {
        ollamaProxyTags: fetchOllamaTagsBridge,
      });
      setOllamaModels(models);
      if (models.length > 0 && !models.includes(currentModel)) {
        updateModel(models[0]);
      } else if (models.length === 0) {
        setTestError("Connected to Ollama, but no models are pulled yet (run: ollama pull llama3.2).");
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Could not list local Ollama models");
    } finally {
      setLoadingOllamaModels(false);
    }
  }

  async function handleRunTest(e: FormEvent) {
    e.preventDefault();
    if (runningTest) return;
    setRunningTest(true);
    setTestResult(null);
    setTestError(null);
    try {
      const messages: AiChatMessage[] = [
        { role: "system", content: "You are a concise scientific LaTeX writing assistant inside PaperForge." },
        { role: "user", content: testPrompt.trim() || DEFAULT_TEST_PROMPT },
      ];
      const result = await sendAiChat(settings, messages, {
        ollamaProxyChat: chatOllamaBridge,
      });
      setTestResult(result);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Provider test prompt failed");
    } finally {
      setRunningTest(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="AI Provider Settings">
      <div className="modal-card ai-modal-card">
        <div className="modal-head-row">
          <div>
            <h3>AI Provider Settings (BYOK & Local)</h3>
            <p className="muted">
              API keys stay strictly in browser <code>localStorage</code> and are never sent to PaperForge servers.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="ai-provider-tabs" role="tablist" aria-label="AI Providers">
          {AI_PROVIDER_ORDER.map((id) => {
            const p = AI_PROVIDERS[id];
            const configured = id === "ollama" ? true : Boolean(settings.apiKeys[id].trim());
            const active = provider === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ai-tab-btn ${active ? "active" : ""}`}
                onClick={() => selectProvider(id)}
              >
                <span>{p.label}</span>
                <span className={`ai-tab-dot ${configured ? "ready" : ""}`} title={configured ? "Configured" : "No key"} />
              </button>
            );
          })}
        </div>

        <div className="ai-config-grid">
          <div className="ai-field">
            <label htmlFor="ai-model-select">Model preset</label>
            <select
              id="ai-model-select"
              className="folder-input"
              value={availableModels.includes(currentModel) ? currentModel : "__custom__"}
              onChange={(e) => {
                if (e.target.value !== "__custom__") {
                  updateModel(e.target.value);
                }
              }}
            >
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
              {!availableModels.includes(currentModel) && <option value="__custom__">Custom ({currentModel})</option>}
            </select>
          </div>

          <div className="ai-field">
            <label htmlFor="ai-model-input">Custom model ID</label>
            <input
              id="ai-model-input"
              type="text"
              className="folder-input"
              value={currentModel}
              onChange={(e) => updateModel(e.target.value)}
              placeholder={meta.defaultModel}
            />
          </div>
        </div>

        {meta.requiresKey ? (
          <div className="ai-field">
            <label htmlFor="ai-api-key">{meta.label} API Key (stored locally only)</label>
            <div className="ai-inline-row">
              <input
                id="ai-api-key"
                type={revealKey ? "text" : "password"}
                className="folder-input"
                value={currentKey}
                onChange={(e) => updateApiKey(e.target.value)}
                placeholder={meta.keyPlaceholder}
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" className="btn btn-secondary" onClick={() => setRevealKey((v) => !v)}>
                {revealKey ? "Hide" : "Show"}
              </button>
              {currentKey && (
                <button type="button" className="btn btn-danger" onClick={() => updateApiKey("")}>
                  Clear
                </button>
              )}
            </div>
            <span className="muted">Endpoint: <code>{meta.endpointLabel}</code></span>
          </div>
        ) : (
          <div className="ai-field">
            <label htmlFor="ai-ollama-url">Local Ollama URL (loopback only, no API key needed)</label>
            <div className="ai-inline-row">
              <input
                id="ai-ollama-url"
                type="text"
                className="folder-input"
                value={settings.ollamaBaseUrl}
                onChange={(e) => onChangeSettings({ ...settings, ollamaBaseUrl: e.target.value })}
                placeholder="http://127.0.0.1:11434"
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleRefreshOllama}
                disabled={loadingOllamaModels}
              >
                {loadingOllamaModels ? "Scanning..." : "Scan Local Models"}
              </button>
            </div>
          </div>
        )}

        <form className="ai-test-box" onSubmit={handleRunTest}>
          <div className="ai-test-head">
            <strong>Test Prompt ({meta.label} / {currentModel})</strong>
            <button
              type="button"
              className="btn-link"
              onClick={() => setShowPayloadPreview((v) => !v)}
            >
              {showPayloadPreview ? "Hide outgoing payload" : "Inspect outgoing payload"}
            </button>
          </div>
          <textarea
            className="ai-prompt-textarea"
            rows={2}
            value={testPrompt}
            onChange={(e) => setTestPrompt(e.target.value)}
            aria-label="Test prompt message"
          />
          {showPayloadPreview && <pre className="log-pre">{payloadPreview}</pre>}

          <div className="modal-actions">
            <button type="submit" className="btn btn-primary" disabled={runningTest}>
              {runningTest ? "Running Test Prompt..." : "Run Test Prompt"}
            </button>
          </div>

          {testError && <div className="notice-box notice-error">{testError}</div>}
          {testResult && (
            <div className="ai-test-result">
              <div className="muted">
                Succeeded via <strong>{AI_PROVIDERS[testResult.provider].label}</strong> (<code>{testResult.model}</code>) in{" "}
                {testResult.durationMs} ms ({testResult.transport})
              </div>
              <p className="ai-reply-text">{testResult.text}</p>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
