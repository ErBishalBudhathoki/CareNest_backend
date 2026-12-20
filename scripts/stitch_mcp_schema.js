require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const url = process.env.STITCH_API_URL_MCP;
const apiKey = process.env.STITCH_API_KEY;
async function rpc(method, params, id) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-Goog-Api-Key': apiKey },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await res.text();
  let body = text;
  if (text.startsWith('event:') || text.startsWith('data:')) {
    const dataLines = text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
    body = dataLines[dataLines.length - 1] || text;
  }
  try { return JSON.parse(body); } catch (_) { return { raw: text.slice(0, 300) }; }
}
(async () => {
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'carenest-flow-export', version: '1.0.0' } }, 1);
  const tools = await rpc('tools/list', {}, 2);
  const wanted = (process.argv[2] || '').split(',').filter(Boolean);
  for (const t of tools.result.tools) {
    if (wanted.length && !wanted.includes(t.name)) continue;
    console.log('=== ' + t.name);
    console.log(JSON.stringify(t.inputSchema, null, 1).slice(0, 4000));
  }
})();
