// For elements, views and documents. When assert.equal fails on a jsdom element, building its message can take
// many gigabytes of memory; this names the two nodes and no more.
import assert from 'node:assert/strict';

const brief = (node) => {
  if (node == null) return String(node);
  const classes = typeof node.className === 'string' ? node.className.trim().split(/\s+/).filter(Boolean) : [];
  return `<${[String(node.nodeName ?? node.type?.name ?? typeof node).toLowerCase(), ...classes].join('.')}>`;
};

export function sameNode(actual, expected, message = 'not the same node') {
  if (actual !== expected) assert.fail(`${message}: got ${brief(actual)}, expected ${brief(expected)}`);
}
