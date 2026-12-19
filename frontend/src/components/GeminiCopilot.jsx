import React, { useCallback, useEffect, useRef, useState } from 'react';
import { sendGeminiChat } from '../api';

const STARTER_CHIPS = [
  { label: 'Explain this tab', prompt: 'Explain this tab and the science behind it.' },
  { label: 'Open 3D Terrain Twin', prompt: 'Take me to the 3D Terrain Twin and turn on elevation layers.' },
  { label: 'What is a GLOF?', prompt: 'What is a GLOF and why is Gilgit-Baltistan at risk?' },
  { label: 'Show flood wave scrubber', prompt: 'Show the flood wave scrubber in Breach Simulator.' },
  { label: 'Take me to the Guide', prompt: 'Jump to the Guide tab.' },
];

function renderSimpleMarkdown(text) {
  if (!text) return null;
  const lines = String(text).split('\n');
  return lines.map((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed) return <div key={idx} style={{ height: 6 }} />;
    const parts = trimmed.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    const rendered = parts.map((part, pIdx) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={pIdx} style={{ color: '#f8fafc', fontWeight: 700 }}>
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code
            key={pIdx}
            style={{
              background: 'rgba(0,136,255,0.16)',
              color: '#38bdf8',
              padding: '1px 5px',
              borderRadius: 5,
              fontSize: '0.9em',
            }}
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return <React.Fragment key={pIdx}>{part}</React.Fragment>;
    });
    return (
      <div key={idx} style={{ marginBottom: 4, lineHeight: 1.48 }}>
        {rendered}
      </div>
    );
  });
}

function highlightDomElement(componentId) {
  if (typeof document === 'undefined' || !componentId) return false;
  const selectors = [
    `[data-testid="${componentId}"]`,
    `[data-copilot-id="${componentId}"]`,
    `#${componentId}`,
  ];
  let el = null;
  for (const sel of selectors) {
    try {
      el = document.querySelector(sel);
      if (el) break;
    } catch {
      // ignore invalid selector
    }
  }
  if (!el) return false;
  try {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('glof-ai-highlight-pulse');
    // Force reflow via rAF to avoid layout thrashing
    requestAnimationFrame(() => {
      el.classList.add('glof-ai-highlight-pulse');
      window.setTimeout(() => {
        el.classList.remove('glof-ai-highlight-pulse');
      }, 2400);
    });
    return true;
  } catch {
    return false;
  }
}

const GeminiCopilot = React.memo(function GeminiCopilot({
  activeTab,
  activeTabLabel,
  selectedLake,
  kpis,
  onNavigateTab,
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: "Hi! I'm **GLOF-EYE Copilot**. Ask me about any tab, glacial lake science, or tell me to navigate and toggle layers for you.",
      actions: [],
    },
  ]);

  const abortRef = useRef(null);
  const listEndRef = useRef(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (open && listEndRef.current) {
      requestAnimationFrame(() => {
        listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      });
    }
  }, [messages, open, loading]);

  const executeActions = useCallback(
    (actions) => {
      if (!Array.isArray(actions) || actions.length === 0) return;
      for (const act of actions) {
        try {
          const name = act?.name;
          const args = act?.args || {};
          if (name === 'navigate_to_tab' && args.tab_id) {
            onNavigateTab?.(String(args.tab_id));
          } else if (name === 'toggle_map_layer' && args.layer_name) {
            window.dispatchEvent(
              new CustomEvent('glof:copilot-action', {
                detail: { type: 'toggle_map_layer', layer_name: args.layer_name, enabled: Boolean(args.enabled) },
              }),
            );
          } else if (name === 'set_flood_scrubber' && args.time_or_index != null) {
            window.dispatchEvent(
              new CustomEvent('glof:copilot-action', {
                detail: { type: 'set_flood_scrubber', time_or_index: args.time_or_index },
              }),
            );
          } else if (name === 'highlight_component' && args.component_id) {
            highlightDomElement(String(args.component_id));
          }
        } catch {
          // Guarded: never allow a tool dispatch to crash the dashboard
        }
      }
    },
    [onNavigateTab],
  );

  const sendMessage = useCallback(
    async (rawText) => {
      const text = String(rawText ?? input).trim();
      if (!text || loading) return;

      setInput('');
      const userMsg = { id: `u-${Date.now()}`, role: 'user', text, actions: [] };
      setMessages((prev) => [...prev, userMsg]);
      setLoading(true);

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const historyPayload = messages
          .filter((m) => m.id !== 'welcome')
          .slice(-8)
          .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.text }));

        const res = await sendGeminiChat(
          {
            message: text,
            history: historyPayload,
            context: {
              active_tab: activeTab || 'command',
              active_tab_label: activeTabLabel || activeTab || 'Sentinel Command',
              selected_lake: selectedLake
                ? {
                    id: selectedLake.id,
                    name: selectedLake.name,
                    area_ha: selectedLake.area_ha,
                    risk_level: selectedLake.risk_level,
                    latitude: selectedLake.latitude,
                    longitude: selectedLake.longitude,
                  }
                : null,
              kpis: kpis || null,
            },
          },
          { signal: controller.signal },
        );

        const actions = Array.isArray(res?.actions) ? res.actions : [];
        if (actions.length > 0) {
          executeActions(actions);
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: res?.reply || 'Done! Let me know what you would like to explore next.',
            actions,
          },
        ]);
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') return;
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: 'I could not reach the AI service right now, but the rest of **GLOF-EYE** is unaffected. Please try again in a moment.',
            actions: [],
          },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [input, loading, messages, activeTab, activeTabLabel, selectedLake, kpis, executeActions],
  );

  const handleClear = () => {
    abortRef.current?.abort();
    setLoading(false);
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: "Chat cleared. I'm viewing **" + (activeTabLabel || activeTab) + '** — ask me anything or give a navigation command!',
        actions: [],
      },
    ]);
  };

  return (
    <div
      data-testid="gemini-copilot-root"
      style={{
        position: 'fixed',
        right: 20,
        bottom: 20,
        zIndex: 1400,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        pointerEvents: 'none',
      }}
    >
      {/* Expandable Glassmorphic Drawer */}
      {open && (
        <div
          role="dialog"
          aria-label="GLOF-EYE AI Copilot"
          style={{
            pointerEvents: 'auto',
            width: 'min(390px, calc(100vw - 32px))',
            height: 'min(540px, calc(100vh - 110px))',
            marginBottom: 12,
            borderRadius: 18,
            background: 'rgba(8, 16, 30, 0.94)',
            backdropFilter: 'blur(18px)',
            WebkitBackdropFilter: 'blur(18px)',
            border: '1px solid rgba(0, 136, 255, 0.42)',
            boxShadow: '0 22px 54px rgba(0, 0, 0, 0.55), 0 0 28px rgba(0, 136, 255, 0.16)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            willChange: 'transform, opacity',
          }}
        >
          {/* Header */}
          <div
            style={{
              padding: '12px 14px',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              background: 'linear-gradient(135deg, rgba(0,136,255,0.16), rgba(8,16,30,0.4))',
            }}
          >
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: 999, background: '#0088FF', boxShadow: '0 0 10px #0088FF' }} />
                GLOF-EYE AI Copilot
              </div>
              <div
                style={{
                  marginTop: 3,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  padding: '2px 8px',
                  borderRadius: 999,
                  background: 'rgba(0,136,255,0.16)',
                  border: '1px solid rgba(0,136,255,0.32)',
                  fontSize: 10.5,
                  fontWeight: 700,
                  color: '#38bdf8',
                }}
              >
                Viewing: {activeTabLabel || activeTab}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                onClick={handleClear}
                title="Clear chat"
                style={{
                  padding: '5px 9px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(255,255,255,0.05)',
                  color: '#cbd5e1',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close AI Copilot"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'rgba(255,255,255,0.06)',
                  color: '#f8fafc',
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ×
              </button>
            </div>
          </div>

          {/* Starter Chips */}
          <div
            style={{
              padding: '8px 12px',
              display: 'flex',
              gap: 6,
              flexWrap: 'wrap',
              borderBottom: '1px solid rgba(255,255,255,0.06)',
              background: 'rgba(15,23,42,0.45)',
            }}
          >
            {STARTER_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={loading}
                onClick={() => sendMessage(chip.prompt)}
                style={{
                  padding: '4px 9px',
                  borderRadius: 999,
                  border: '1px solid rgba(0,136,255,0.34)',
                  background: 'rgba(0,136,255,0.12)',
                  color: '#bae6fd',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: loading ? 'not-allowed' : 'pointer',
                }}
              >
                {chip.label}
              </button>
            ))}
          </div>

          {/* Messages */}
          <div
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {messages.map((m) => {
              const isUser = m.role === 'user';
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: isUser ? 'flex-end' : 'flex-start',
                    maxWidth: '88%',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div
                    style={{
                      padding: '9px 12px',
                      borderRadius: isUser ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                      background: isUser ? '#0088FF' : 'rgba(16, 29, 51, 0.95)',
                      border: isUser ? 'none' : '1px solid rgba(255,255,255,0.09)',
                      color: isUser ? '#ffffff' : '#e2e8f0',
                      fontSize: 12.5,
                    }}
                  >
                    {isUser ? m.text : renderSimpleMarkdown(m.text)}
                  </div>
                  {Array.isArray(m.actions) && m.actions.length > 0 && (
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {m.actions.map((act, idx) => (
                        <span
                          key={`${m.id}-act-${idx}`}
                          style={{
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: 'rgba(94, 234, 212, 0.14)',
                            border: '1px solid rgba(94, 234, 212, 0.36)',
                            color: '#5eead4',
                            fontSize: 10.5,
                            fontWeight: 700,
                          }}
                        >
                          ✓ {act.label || act.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {loading && (
              <div
                style={{
                  alignSelf: 'flex-start',
                  padding: '8px 12px',
                  borderRadius: 12,
                  background: 'rgba(16, 29, 51, 0.9)',
                  border: '1px solid rgba(0,136,255,0.28)',
                  color: '#38bdf8',
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                Thinking…
              </div>
            )}
            <div ref={listEndRef} />
          </div>

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(input);
            }}
            style={{
              padding: '10px 12px',
              borderTop: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              gap: 8,
              background: 'rgba(6, 12, 24, 0.95)',
            }}
          >
            <input
              type="text"
              aria-label="Ask GLOF-EYE AI Copilot"
              placeholder="Ask about GLOFs or say 'Open 3D Terrain Twin'…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              style={{
                flex: 1,
                padding: '9px 12px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.14)',
                background: 'rgba(15, 23, 42, 0.9)',
                color: '#f8fafc',
                fontSize: 12.5,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              style={{
                padding: '9px 14px',
                borderRadius: 10,
                border: 'none',
                background: loading || !input.trim() ? 'rgba(0,136,255,0.35)' : '#0088FF',
                color: '#ffffff',
                fontWeight: 800,
                fontSize: 12.5,
                cursor: loading || !input.trim() ? 'not-allowed' : 'pointer',
              }}
            >
              Send
            </button>
          </form>
        </div>
      )}

      {/* Floating Launcher Button */}
      <button
        type="button"
        data-testid="gemini-copilot-launcher"
        title="Ask GLOF-EYE AI"
        aria-label="Ask GLOF-EYE AI"
        onClick={() => setOpen((v) => !v)}
        style={{
          pointerEvents: 'auto',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '11px 16px',
          borderRadius: 999,
          border: '1px solid rgba(186, 230, 253, 0.45)',
          background: 'linear-gradient(135deg, #0088FF, #0284c7)',
          color: '#ffffff',
          fontWeight: 800,
          fontSize: 13,
          cursor: 'pointer',
          boxShadow: '0 10px 28px rgba(0, 136, 255, 0.42), 0 0 18px rgba(0, 136, 255, 0.25)',
          transition: 'transform 160ms ease, opacity 160ms ease',
          willChange: 'transform',
        }}
      >
        <span style={{ fontSize: 15 }}>✦</span>
        <span>{open ? 'Close AI' : 'Ask GLOF-EYE AI'}</span>
      </button>
    </div>
  );
});

export default GeminiCopilot;
