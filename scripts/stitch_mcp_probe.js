/**
 * Probe the Google Stitch MCP endpoint configured in backend/.env
 * (STITCH_API_URL_MCP + STITCH_API_KEY) and print its available tools.
 * Never prints the URL key or API key.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const url = process.env.STITCH_API_URL_MCP;
const apiKey = process.env.STITCH_API_KEY;

if (!url) {
  console.error('STITCH_API_URL_MCP is not set in backend/.env');
  process.exit(1);
}
if (!apiKey) {
  console.error('STITCH_API_KEY is not set in backend/.env');
  process.exit(1);
}

async function rpc(method, params, id) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-Goog-Api-Key': apiKey,
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  let body = text;
  // Streamable HTTP may return SSE frames.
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
    json = { raw: text.slice(0, 400) };
  }
  return { status: res.status, json };
}

(async () => {
  const init = await rpc(
    'initialize',
    {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'carenest-flow-export', version: '1.0.0' },
    },
    1,
  );
  console.log('initialize status:', init.status);
  console.log('server:', JSON.stringify(init.json.result?.serverInfo || init.json.error || init.json).slice(0, 300));
  const tools = await rpc('tools/list', {}, 2);
  console.log('tools/list status:', tools.status);
  const list = tools.json.result?.tools || [];
  console.log('tool count:', list.length);
  for (const t of list) {
    console.log('-', t.name, '::', String(t.description || '').slice(0, 140).replace(/\s+/g, ' '));
  }
  if (!list.length) console.log('raw:', JSON.stringify(tools.json).slice(0, 500));
})().catch((e) => {
  console.error('probe error:', e.message);
  process.exit(1);
});
