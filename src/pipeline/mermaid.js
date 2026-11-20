/**
 * Graph -> Mermaid compiler — ported from gitdiagram mermaid.ts/graph.ts,
 * reduced to the essentials: sanitize ids, emit subgraphs, validate edges.
 */

function nodeId(label, index) {
  const id = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || `n${index}`;
  return `n_${id}`;
}

function mermaidLabel(label) {
  return String(label).replace(/"/g, "'");
}

export function compileMermaid(graph) {
  const ids = new Map();
  graph.nodes.forEach((n, i) => ids.set(n.id ?? n.label, nodeId(n.label, i)));

  const resolve = (ref) => ids.get(ref) || null;
  const groups = new Map();
  graph.nodes.forEach((n) => {
    if (n.group) {
      if (!groups.has(n.group)) groups.set(n.group, []);
      groups.get(n.group).push(ids.get(n.id ?? n.label));
    }
  });

  const lines = ['graph TD'];
  for (const [group, members] of groups) {
    lines.push(`  subgraph ${nodeId(group, 0)}["${mermaidLabel(group)}"]`);
    for (const m of members) lines.push(`    ${m}`);
    lines.push('  end');
  }
  for (const n of graph.nodes) {
    const id = ids.get(n.id ?? n.label);
    if (!groups.has(n.group)) lines.push(`  ${id}["${mermaidLabel(n.label)}"]`);
  }
  for (const e of graph.edges) {
    const from = resolve(e.from), to = resolve(e.to);
    if (!from || !to) continue; // drop edges referencing unknown nodes
    const arrow = e.dashed ? '-.->' : '-->';
    const label = e.label ? `|${mermaidLabel(e.label)}|` : (e.type ? `|${mermaidLabel(e.type)}|` : '');
    lines.push(`  ${from} ${arrow}${label} ${to}`);
  }
  return lines.join('\n');
}
