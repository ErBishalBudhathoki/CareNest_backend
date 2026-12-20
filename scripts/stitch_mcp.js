#!/usr/bin/env node
/**
 * Minimal Google Stitch MCP client (backend/.env: STITCH_API_URL_MCP, STITCH_API_KEY).
 *
 * Usage:
 *   node scripts/stitch_mcp.js call <tool> '<json args>' [--out file]
 *   node scripts/stitch_mcp.js tools
 *
 * Prints the tool result content (JSON if parseable). Never prints credentials.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const fs = require('fs');

const url = process.env.STITCH_API_URL_MCP;
const apiKey = process.env.STITCH_API_KEY;
if (!url || !apiKey) {
  console.error('STITCH_API_URL_MCP / STITCH_API_KEY missing in backend/.env');
  process.exit(1);
}

let nextId = 1;
async function rpc(method, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-Goog-Api-Key': apiKey,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  });
  const text = await res.text();
  let body = text;
  if (text.startsWith('event:') || text.startsWith('data:')) {
    const dataLines = text
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim());
    body = dataLines[dataLines.length - 1] || text;
  }
  let json;
  try {
    json = JSON.parse(body);
  } catch (_) {
    throw new Error(`Non-JSON MCP response (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
  if (json.error) {
    throw new Error(`MCP error: ${JSON.stringify(json.error).slice(0, 600)}`);
  }
  return json.result;
}

async function main() {
  const [cmd, tool, argsRaw] = process.argv.slice(2);
  await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'carenest-flow-export', version: '1.0.0' },
  });
  if (cmd === 'tools') {
    const res = await rpc('tools/list', {});
    for (const t of res.tools || []) console.log(t.name);
    return;
  }
  if (cmd !== 'call') {
    console.error('Usage: stitch_mcp.js call <tool> \'<json>\' | tools');
    process.exit(1);
  }
  const args = argsRaw ? JSON.parse(argsRaw) : {};
  const result = await rpc('tools/call', { name: tool, arguments: args });
  const content = result?.content || [];
  const texts = content.filter((c) => c.type === 'text').map((c) => c.text);
  const outIdx = process.argv.indexOf('--out');
  if (outIdx > -1 && process.argv[outIdx + 1]) {
    fs.writeFileSync(process.argv[outIdx + 1], texts.join('\n'));
    console.log(`saved ${texts.join('\n').length} chars to ${process.argv[outIdx + 1]}`);
    return;
  }
  if (result?.isError) {
    console.error('TOOL ERROR:', texts.join('\n').slice(0, 1000));
    process.exit(2);
  }
  for (const t of texts) console.log(t.length > 4000 ? t.slice(0, 4000) + '…' : t);
  for (const c of content) {
    if (c.type !== 'text') console.log(`[${c.type} content]`, Object.keys(c).join(','));
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
