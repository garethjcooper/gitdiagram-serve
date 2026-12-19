/**
 * LLM client + planner — provider-agnostic OpenAI-compatible chat completions.
 * Replaces gitdiagram's openai.ts/model-config.ts (no provider lock-in).
 */

import { SYSTEM_FIRST_PROMPT, SYSTEM_GRAPH_PROMPT, withEdgeVocabulary } from './prompts.js';

const BASE_URL = process.env.GITDIAGRAM_SERVE_LLM_BASE_URL || 'https://api.openai.com/v1';
const API_KEY = process.env.GITDIAGRAM_SERVE_LLM_API_KEY || '';
const DEFAULT_MODEL = process.env.GITDIAGRAM_SERVE_LLM_MODEL || 'gpt-4o-mini';
// Sampling temperature for LLM calls. Default 0.0 (deterministic); set e.g.
// GITDIAGRAM_SERVE_LLM_TEMPERATURE=0.7. Invalid values fall back to 0.0.
export function resolveTemperature(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0.0;
}
const TEMPERATURE = resolveTemperature(process.env.GITDIAGRAM_SERVE_LLM_TEMPERATURE);
// When on (any value other than '0'/'false'), both planner prompts get the
// architxt-style edge/relationship label vocabulary appended. Default off.
const EDGE_VOCABULARY = !['', '0', 'false', 'off', 'no'].includes(
  String(process.env.GITDIAGRAM_SERVE_EDGE_VOCABULARY ?? '').toLowerCase(),
);
const FIRST_PROMPT = EDGE_VOCABULARY ? withEdgeVocabulary(SYSTEM_FIRST_PROMPT) : SYSTEM_FIRST_PROMPT;
const GRAPH_PROMPT = EDGE_VOCABULARY ? withEdgeVocabulary(SYSTEM_GRAPH_PROMPT) : SYSTEM_GRAPH_PROMPT;

async function chat(messages, model, maxTokens) {
  if (!API_KEY) throw Object.assign(new Error('GITDIAGRAM_SERVE_LLM_API_KEY not configured'), { status: 500 });
  const res = await fetch(`${BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + API_KEY },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature: TEMPERATURE }),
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
  // Strip any nested/duplicated tags the model may echo inside its answer
  const inner = text.replace(new RegExp(`</?${tag}>`, 'g'), '');
  const m = inner.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return (m ? m[1] : inner).trim();
}

/**
 * Extract the first balanced {...} block from text — LLMs frequently wrap
 * JSON in fences or add prose despite instructions.
 */
function extractJson(raw) {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1] : trimmed;
  const start = candidate.indexOf('{');
  if (start === -1) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return candidate.slice(start, i + 1); }
  }
  return null;
}

export async function generateExplanation(sourceContext, options = {}) {
  const model = options.model || DEFAULT_MODEL;
  const factsBlock = sourceContext.deterministicFacts ? `\n\n<deterministic_imports>\n${sourceContext.deterministicFacts}\n</deterministic_imports>` : '';
  const manifestBlock = sourceContext.deployManifests ? `\n\n<deploy_manifests>\n${sourceContext.deployManifests}\n</deploy_manifests>` : '';
  const envBlock = sourceContext.envKeys ? `\n\n<env_config>\n${sourceContext.envKeys}\n</env_config>` : '';
  const symbolBlock = sourceContext.symbolIndex ? `\n\n<symbol_index>\n${sourceContext.symbolIndex}\n</symbol_index>` : '';
  const user = `<file_tree>\n${sourceContext.fileTree}\n</file_tree>\n\n<readme>\n${sourceContext.readme}\n</readme>\n\n<source_files>\n${sourceContext.sourceIndex}\n\n${sourceContext.sourceFiles}\n</source_files>${factsBlock}${manifestBlock}${envBlock}${symbolBlock}`;
  const { text, usage } = await chat(
    [{ role: 'system', content: FIRST_PROMPT }, { role: 'user', content: user }],
    model,
    4096,
  );
  return { text: extractTag(text, 'explanation'), usage };
}

export async function generateGraph(explanation, options = {}) {
  const model = options.model || DEFAULT_MODEL;
  const maxTokens = options.maxTokens || 8192;
  const factsBlock = explanation.deterministicFacts ? `\n\n<deterministic_imports>\n${explanation.deterministicFacts}\n</deterministic_imports>` : '';
  const manifestBlock = explanation.deployManifests ? `\n\n<deploy_manifests>\n${explanation.deployManifests}\n</deploy_manifests>` : '';
  const envBlock = explanation.envKeys ? `\n\n<env_config>\n${explanation.envKeys}\n</env_config>` : '';
  const symbolBlock = explanation.symbolIndex ? `\n\n<symbol_index>\n${explanation.symbolIndex}\n</symbol_index>` : '';
  const universeBlock = explanation.nodeUniverse ? `\n\n<node_universe>\n${explanation.nodeUniverse}\n</node_universe>` : '';
  let lastErr;
  // Two attempts: the graph pass is frequently truncated at low budgets on
  // smaller models — retry once with a larger budget before giving up.
  for (const budget of [maxTokens, 16384]) {
    const { text, usage } = await chat(
      [{ role: 'system', content: GRAPH_PROMPT }, { role: 'user', content: `<explanation>\n${explanation.text}\n</explanation>${factsBlock}${manifestBlock}${envBlock}${symbolBlock}${universeBlock}` }],
      model,
      budget,
    );
    const raw = extractTag(text, 'graph');
    const jsonText = extractJson(raw);
    try {
      if (!jsonText) throw new Error('no JSON object found');
      const graph = JSON.parse(jsonText);
      if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
        throw new Error('Graph missing nodes/edges arrays');
      }
      return { ...graph, usage };
    } catch (err) {
      lastErr = Object.assign(
        new Error(`LLM returned invalid graph JSON (${err.message}, ${budget} tok budget): ${jsonText ? jsonText.slice(0, 200) : raw.slice(0, 200)}`),
        { status: 502 },
      );
    }
  }
  throw lastErr;
}
