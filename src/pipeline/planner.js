/**
 * LLM client + planner — provider-agnostic OpenAI-compatible chat completions.
 * Replaces gitdiagram's openai.ts/model-config.ts (no provider lock-in).
 */

import { SYSTEM_FIRST_PROMPT, SYSTEM_GRAPH_PROMPT } from './prompts.js';

const BASE_URL = process.env.GITDIAGRAM_SERVE_LLM_BASE_URL || 'https://api.openai.com/v1';
const API_KEY = process.env.GITDIAGRAM_SERVE_LLM_API_KEY || '';
const DEFAULT_MODEL = process.env.GITDIAGRAM_SERVE_LLM_MODEL || 'gpt-4o-mini';

async function chat(messages, model, maxTokens) {
  if (!API_KEY) throw Object.assign(new Error('GITDIAGRAM_SERVE_LLM_API_KEY not configured'), { status: 500 });
  const res = await fetch(`${BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + API_KEY },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature: 0.2 }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw Object.assign(new Error(`LLM request failed (${res.status}): ${text.slice(0, 300)}`), { status: 502 });
  }
  const data = await res.json();
  return {
    text: data.choices?.[0]?.message?.content || '',
    usage: {
      promptTokens: data.usage?.prompt_tokens || 0,
      completionTokens: data.usage?.completion_tokens || 0,
    },
  };
}

function extractTag(text, tag) {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : text.trim();
}

export async function generateExplanation(sourceContext, options = {}) {
  const model = options.model || DEFAULT_MODEL;
  const user = `<file_tree>\n${sourceContext.fileTree}\n</file_tree>\n\n<readme>\n${sourceContext.readme}\n</readme>\n\n<source_files>\n${sourceContext.sourceIndex}\n\n${sourceContext.sourceFiles}\n</source_files>`;
  const { text, usage } = await chat(
    [{ role: 'system', content: SYSTEM_FIRST_PROMPT }, { role: 'user', content: user }],
    model,
    4096,
  );
  return { text: extractTag(text, 'explanation'), usage };
}

export async function generateGraph(explanation, options = {}) {
  const model = options.model || DEFAULT_MODEL;
  const { text, usage } = await chat(
    [{ role: 'system', content: SYSTEM_GRAPH_PROMPT }, { role: 'user', content: `<explanation>\n${explanation.text}\n</explanation>` }],
    model,
    4096,
  );
  const raw = extractTag(text, 'graph');
  let graph;
  try {
    graph = JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('LLM returned invalid graph JSON'), { status: 502 });
  }
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw Object.assign(new Error('Graph missing nodes/edges arrays'), { status: 502 });
  }
  return { ...graph, usage };
}
