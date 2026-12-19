/**
 * Deterministic structured report compiler — PURE function of the composed
 * graph skeleton. Replaces the LLM-written "Components" / "Relationships"
 * sections of the explanation prose: subsystems and interactions are rendered
 * from the universe grouping and deterministic edges, never from free text.
 *
 * Only structural fields are used (label, path, group, edge from/to/type/
 * evidencePath). LLM annotations (description, prose labels) are ignored so
 * the report is byte-identical across runs at the same repo HEAD.
 */

/** Escape pipes/newlines so a value can never break the markdown table. */
function cell(s) {
  return String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/**
 * Compile the deterministic report markdown.
 * @param {object} graph - composed graph ({ nodes, edges }) after slug, before/after annotations
 * @returns {string} markdown with "## Components" and "## Relationships" tables
 */
export function compileStructuredReport(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const labelOf = (ref) => nodes.find((n) => (n.id ?? n.label) === ref)?.label ?? cell(ref);

  // Group in-repo nodes by subsystem (group key); ungrouped under (root).
  const byGroup = new Map();
  for (const n of nodes) {
    if (n.path == null) continue; // externals get their own section below
    const key = n.group || '(root)';
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(n);
  }
  const groupKeys = [...byGroup.keys()].sort((a, b) => a.localeCompare(b));

  const lines = ['## Components', ''];
  for (const key of groupKeys) {
    lines.push(`### ${cell(key)}`, '');
    lines.push('| Component | Representative path |', '|---|---|');
    const members = byGroup.get(key).slice().sort((a, b) => cell(a.label).localeCompare(cell(b.label)));
    for (const n of members) {
      lines.push(`| **${cell(n.label)}** | \`${cell(n.path)}\` |`);
    }
    lines.push('');
  }

  const externals = nodes.filter((n) => n.path == null);
  if (externals.length) {
    lines.push('### External systems', '');
    lines.push('| External system |', '|---|');
    for (const n of externals.slice().sort((a, b) => cell(a.label).localeCompare(cell(b.label)))) {
      lines.push(`| **${cell(n.label)}** |`);
    }
    lines.push('');
  }

  lines.push('## Relationships', '');
  lines.push('| From | Relationship | To | Evidence |', '|---|---|---|---|');
  const sorted = edges.slice().sort((a, b) =>
    `${labelOf(a.from)}->${labelOf(a.to)}`.localeCompare(`${labelOf(b.from)}->${labelOf(b.to)}`),
  );
  if (!sorted.length) lines.push('| (none) | | | |');
  for (const e of sorted) {
    // Verb: deterministic edge `type`; call-site edges also carry `detLabel`
    // (formatted "GET https://..." / "reads users"), which the LLM never
    // overwrites — using `label` here would leak LLM prose into the report.
    const verb = e.detLabel ? cell(e.detLabel) : cell(e.type) || 'depends-on';
    const ev = e.evidencePath ? `\`${cell(e.evidencePath)}\`` : '';
    lines.push(`| **${labelOf(e.from)}** | ${verb} | **${labelOf(e.to)}** | ${ev} |`);
  }
  lines.push('');
  return lines.join('\n');
}
