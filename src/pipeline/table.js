/**
 * Graph -> markdown tables compiler. Emits the same two-table format as the
 * architxt vision prompt (Systems Inventory + Connection Mappings), whose
 * Connection Mappings columns mirror the edge-ctx table:
 * From | To | Type | Label | Detail | Protocol | Format | Frequency | Auth | Encryption
 *
 * Direction is implicit in From -> To (no arrow symbols). gds edges carry no
 * protocol/format/frequency/auth/encryption metadata, so those cells render "-"
 * (the edge-ctx convention for unknown/unsupported fields).
 */

function cell(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return (s || '-').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '-';
}

/** Resolve an edge endpoint (node id or label) to the node, or null if unknown. */
function endpointNode(ref, graph) {
  return graph.nodes.find((n) => (n.id ?? n.label) === ref) || null;
}

export function compileTable(graph) {
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];

  const lines = ['**Systems Inventory:**', ''];
  lines.push('| System Name | Subsystem | Type | Description |');
  lines.push('|-------------|-----------|------|-------------|');
  for (const n of nodes) {
    const type = n.type || n.shape || '';
    const desc = n.path || n.group || '';
    lines.push(`| ${cell(n.label)} | ${cell(n.group)} | ${cell(type)} | ${cell(desc)} |`);
  }

  lines.push('');
  lines.push('**Connection Mappings:**', '');
  lines.push('| From | To | Type | Label | Detail | Protocol | Format | Frequency | Auth | Encryption |');
  lines.push('|------|----|------|-------|--------|----------|--------|-----------|------|------------|');
  for (const e of edges) {
    const fromNode = e.from ? endpointNode(e.from, graph) : null;
    const toNode = e.to ? endpointNode(e.to, graph) : null;
    if (!fromNode || !toNode) continue; // drop dangling edges, same as compileMermaid
    const cells = [
      cell(fromNode.label),
      cell(toNode.label),
      cell(e.type),
      cell(e.label),
      cell(e.evidencePath),
      '-', '-', '-', '-', '-',
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Resolve the output format for a request.
 * @param {string|undefined} requested - per-request options.outputFormat
 * @returns {'table'|'mermaid'|'both'}
 */
export function resolveOutputFormat(requested) {
  const raw = String(requested ?? process.env.GITDIAGRAM_SERVE_OUTPUT_FORMAT ?? 'table').toLowerCase();
  if (['table', 'mermaid', 'both'].includes(raw)) return raw;
  return 'table';
}
