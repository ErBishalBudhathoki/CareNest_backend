#!/usr/bin/env node
/**
 * Push the CareNest admin screen map into Google Stitch via its MCP endpoint.
 *
 * Inputs:
 *   docs/features/admin_flow/flow.json   (nodes/domains/edges)
 *   docs/features/admin_flow/raw/*.png   (screenshots)
 * State:
 *   docs/features/admin_flow/stitch_state.json  (project + screen ids, resumable)
 *
 * Usage: node scripts/stitch_push_admin_flow.js [--skip-generate] [--skip-screens] [--layout-only]
 * Credentials come from backend/.env (STITCH_API_URL_MCP, STITCH_API_KEY) and are never printed.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const url = process.env.STITCH_API_URL_MCP;
const apiKey = process.env.STITCH_API_KEY;
if (!url || !apiKey) {
  console.error('STITCH_API_URL_MCP / STITCH_API_KEY missing in backend/.env');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '..');
const allArgs = process.argv.slice(2);
const roleArg = allArgs.find((a) => !a.startsWith('--')) || 'admin';
const IS_ADMIN = roleArg === 'admin';
const FLOW_DIR = IS_ADMIN
  ? path.join(ROOT, 'docs', 'features', 'admin_flow')
  : path.join(ROOT, 'docs', 'features', 'user_flows', roleArg);
const RAW_DIR = path.join(FLOW_DIR, 'raw');
const STATE_PATH = path.join(FLOW_DIR, 'stitch_state.json');
const LEGACY_TEST_PROJECT = 'projects/16678264214930297433';
const PROJECT_TITLES = {
  admin: 'CareNest Admin Flow — Screen Map',
  employee: 'CareNest Employee Flow — Screen Map',
  client: 'CareNest Client Flow — Screen Map',
  family: 'CareNest Family Flow — Screen Map',
};
const PROJECT_TITLE = PROJECT_TITLES[roleArg] || `CareNest ${roleArg} Flow — Screen Map`;

const args = new Set(allArgs);
const skipGenerate = args.has('--skip-generate') || args.has('--layout-only');
const skipScreens = args.has('--skip-screens') || args.has('--layout-only');
const layoutOnly = args.has('--layout-only');

let nextId = 1;
async function rpc(method, params, timeoutMs = 600000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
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
    const json = JSON.parse(body);
    if (json.error) throw new Error(JSON.stringify(json.error).slice(0, 500));
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

async function callTool(name, toolArgs, timeoutMs = 600000) {
  const result = await rpc('tools/call', { name, arguments: toolArgs }, timeoutMs);
  const texts = (result?.content || []).filter((c) => c.type === 'text').map((c) => c.text);
  const joined = texts.join('\n');
  if (result?.isError) throw new Error(`${name} failed: ${joined.slice(0, 500)}`);
  return joined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return fallback;
  }
}
function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function parseScreensFromResult(text) {
  // Result text is JSON: { projectId, sessionId, outputComponents: [{ design: { screens: [...] } }] }
  const names = [];
  const re = /"name"\s*:\s*"(projects\/[^"]+\/screens\/[^"]+)"/g;
  let m;
  while ((m = re.exec(text))) names.push(m[1]);
  return [...new Set(names)];
}

async function ensureProject(state) {
  if (state.projectName) return state;
  if (IS_ADMIN && state.legacyTestProjectCleared !== true) {
    try {
      await callTool('delete_project', { name: LEGACY_TEST_PROJECT }, 60000);
    } catch (_) {
      // already gone or not owned; ignore
    }
    state.legacyTestProjectCleared = true;
    saveState(state);
  }
  const created = JSON.parse(
    await callTool('create_project', { title: PROJECT_TITLE }, 60000)
  );
  state.projectName = created.name;
  state.projectId = created.name.split('/').pop();
  state.screens = state.screens || {};
  state.pushed = state.pushed || {};
  saveState(state);
  console.log('created project', state.projectName);
  return state;
}

async function generateChunk(state, nodes) {
  const labels = nodes.map((n, i) => `${i + 1}. ${n.title}`).join('\n');
  const prompt =
    `Generate ${nodes.length} separate minimal blank mobile placeholder screens, one screen per item, ` +
    `do not combine them. Each is a plain #111111 background with a single centered white label ` +
    `containing the exact title given. Screens, in order:\n${labels}`;
  const text = await callTool(
    'generate_screen_from_text',
    { projectId: state.projectId, prompt, deviceType: 'MOBILE' },
    900000
  );
  const names = parseScreensFromResult(text);
  return names;
}

async function ensureScreens(state, nodes) {
  const missing = nodes.filter((n) => !state.screens[n.id]);
  for (let i = 0; i < missing.length; i += 6) {
    const chunk = missing.slice(i, i + 6);
    let names = [];
    try {
      names = await generateChunk(state, chunk);
    } catch (e) {
      console.error('chunk generation failed, will retry individually:', e.message.slice(0, 200));
    }
    for (let j = 0; j < chunk.length; j += 1) {
      const node = chunk[j];
      let screenName = names[j];
      if (!screenName) {
        // Fallback: generate this one on its own.
        for (let attempt = 0; attempt < 3 && !screenName; attempt += 1) {
          try {
            const single = await generateChunk(state, [node]);
            screenName = single[0];
          } catch (e) {
            console.error(`  single generation failed for ${node.id}: ${e.message.slice(0, 120)}`);
            await sleep(4000);
          }
        }
      }
      if (screenName) {
        state.screens[node.id] = screenName;
        saveState(state);
        console.log(`screen ${node.id} -> ${screenName.split('/').pop()}`);
      } else {
        console.error(`!! could not create screen for ${node.id}`);
      }
    }
  }
}

async function ensureScreenshots(state, nodes) {
  state.fullPushed = state.fullPushed || {};
  for (const node of nodes) {
    const screenName = state.screens[node.id];
    if (!screenName) continue;
    // Prefer the scroll-stitched full-length capture; fall back to the viewport shot.
    const fullFile = node.full || null;
    const viewportFile = node.screens && node.screens[0];
    const file = fullFile || viewportFile;
    if (fullFile && state.fullPushed[node.id]) continue;
    if (!fullFile && state.pushed[node.id]) continue;
    const pngPath = path.join(RAW_DIR, file);
    if (!file || !fs.existsSync(pngPath)) {
      console.error(`!! missing screenshot for ${node.id} (${file})`);
      continue;
    }
    const b64 = fs.readFileSync(pngPath).toString('base64');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await callTool(
          'update_screen',
          { name: screenName, screenshotBase64: b64, updateMask: ['screenshot'] },
          180000
        );
        state.pushed[node.id] = true;
        if (fullFile) state.fullPushed[node.id] = true;
        saveState(state);
        console.log(`pushed ${fullFile ? 'full-length ' : ''}screenshot ${node.id}`);
        break;
      } catch (e) {
        console.error(`  update_screen failed for ${node.id} (attempt ${attempt + 1}): ${e.message.slice(0, 160)}`);
        await sleep(3000);
      }
    }
  }
}

function buildScreenHtml(jpegPath, title) {
  // Full-length capture shown edge to edge; the image scales to the card width.
  const img = fs.readFileSync(jpegPath).toString('base64');
  const safeTitle = String(title || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>' + safeTitle + '</title>' +
    '<style>html,body{margin:0;padding:0;background:#ffffff;overflow-x:hidden}' +
    'img{display:block;width:100%;height:auto}</style></head>' +
    '<body><img src="data:image/jpeg;base64,' + img + '" alt="' + safeTitle + '"></body></html>'
  );
}

async function ensureHtml(state, nodes) {
  state.htmlPushed = state.htmlPushed || {};
  const tmpDir = path.join(FLOW_DIR, '.stitch_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  for (const node of nodes) {
    const screenName = state.screens[node.id];
    if (!screenName || state.htmlPushed[node.id]) continue;
    const fullFile = node.full || null;
    if (!fullFile) continue; // only full-length captures are embedded
    const pngPath = path.join(RAW_DIR, fullFile);
    if (!fs.existsSync(pngPath)) {
      console.error(`!! missing full capture for ${node.id} (${fullFile})`);
      continue;
    }
    const jpg = path.join(tmpDir, `${node.id}.jpg`);
    execFileSync('sips', ['--resampleWidth', '540', '-s', 'format', 'jpeg', '-s', 'formatOptions', '62', pngPath, '--out', jpg], {
      stdio: 'ignore',
    });
    const html = buildScreenHtml(jpg, node.title);
    fs.unlinkSync(jpg);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await callTool(
          'update_screen',
          {
            name: screenName,
            htmlCodeBase64: Buffer.from(html).toString('base64'),
            updateMask: ['html_code'],
          },
          240000
        );
        // Stitch re-renders the screenshot from the HTML; put the crisp full-res
        // PNG back as the stored screenshot as well.
        try {
          const b64 = fs.readFileSync(pngPath).toString('base64');
          await callTool('update_screen', { name: screenName, screenshotBase64: b64, updateMask: ['screenshot'] }, 180000);
        } catch (e) {
          console.error(`  screenshot refresh failed for ${node.id}: ${e.message.slice(0, 120)}`);
        }
        state.htmlPushed[node.id] = true;
        saveState(state);
        console.log(`rendered html ${node.id}`);
        break;
      } catch (e) {
        console.error(`  html update failed for ${node.id} (attempt ${attempt + 1}): ${e.message.slice(0, 160)}`);
        await sleep(3000);
      }
    }
  }
  try {
    fs.rmdirSync(tmpDir);
  } catch (_) {
    // not empty or already gone
  }
}

async function applyLayout(state, flow) {
  const W = 320;
  const H = 711;
  const GAP_Y = 110;
  const COL_GAP = 420;
  const instances = [];
  // Canvas height matches the screenshot aspect so full-length captures are not squashed.
  const heightOf = (node) =>
    node.fullSize && node.fullSize[0] > 0
      ? Math.round((W * node.fullSize[1]) / node.fullSize[0])
      : H;
  const stack = (nodes, x, startY) => {
    let y = startY;
    for (const node of nodes) {
      const h = heightOf(node);
      instances.push({
        id: `si-${node.id}`,
        sourceScreen: state.screens[node.id],
        label: node.title,
        x,
        y,
        width: W,
        height: h,
        type: 'SCREEN_INSTANCE',
      });
      y += h + GAP_Y;
    }
    return y;
  };

  const byDomain = new Map();
  for (const node of flow.nodes) {
    if (!state.screens[node.id]) continue;
    if (node.kind === 'sub') continue;
    if (!byDomain.has(node.domain)) byDomain.set(node.domain, []);
    byDomain.get(node.domain).push(node);
  }

  // Entry row: admin dashboard -> command desk
  const entry = flow.nodes.filter((n) => n.domain === 'home' && state.screens[n.id]);
  entry.forEach((node, idx) => {
    const h = heightOf(node);
    instances.push({
      id: `si-${node.id}`,
      sourceScreen: state.screens[node.id],
      label: node.title,
      x: idx * COL_GAP,
      y: 90,
      width: W,
      height: h,
      type: 'SCREEN_INSTANCE',
    });
  });

  let col = 0;
  for (const domain of flow.domains.filter((d) => d.id !== 'home')) {
    const tiles = byDomain.get(domain.id) || [];
    const subs = flow.nodes.filter(
      (n) => n.domain === domain.id && n.kind === 'sub' && state.screens[n.id]
    );
    if (tiles.length === 0 && subs.length === 0) continue;
    const x = COL_GAP * (2 + col);
    const heading = !IS_ADMIN
      ? `${domain.title.toUpperCase()}  ·  Dashboard → screen`
      : domain.id === 'settings'
        ? `${domain.title.toUpperCase()}  ·  Dashboard gear icon → Settings`
        : `${domain.title.toUpperCase()}  ·  Command Desk → tile`;
    instances.push({
      id: `ti-${domain.id}`,
      type: 'TEXT_INSTANCE',
      textContent: heading,
      label: `${domain.title} — ${!IS_ADMIN ? 'Dashboard → screen' : domain.id === 'settings' ? 'Dashboard → Settings' : 'Command Desk → tile'}`,
      x,
      y: 0,
      width: 760,
      height: 70,
    });
    stack(tiles, x, 90);
    if (subs.length > 0) {
      if (tiles.length === 0) {
        stack(subs, x, 90);
      } else {
        const sx = x + W + 40;
        instances.push({
          id: `ti-${domain.id}-subs`,
          type: 'TEXT_INSTANCE',
          textContent: 'DRILL-DOWN SCREENS',
          label: 'Drill-down screens',
          x: sx,
          y: 0,
          width: 360,
          height: 70,
        });
        stack(subs, sx, 90);
      }
    }
    col += 1;
  }

  await callTool(
    'update_project',
    { name: state.projectName, updateMask: ['screen_instances'], screenInstances: instances },
    180000
  );
  console.log(`layout applied: ${instances.length} canvas instances`);
}

(async () => {
  const flow = loadJson(path.join(FLOW_DIR, 'flow.json'), null);
  if (!flow) {
    console.error('flow.json missing — build it first');
    process.exit(1);
  }
  const state = loadJson(STATE_PATH, {
    screens: {},
    pushed: {},
    legacyTestProjectCleared: false,
  });
  await ensureProject(state);
  if (!skipGenerate) await ensureScreens(state, flow.nodes);
  if (!skipScreens) await ensureScreenshots(state, flow.nodes);
  if (!skipScreens) await ensureHtml(state, flow.nodes);
  if (!layoutOnly || true) await applyLayout(state, flow);
  console.log('done. project:', state.projectName);
})().catch((e) => {
  console.error('stitch push failed:', e.message.slice(0, 600));
  process.exit(1);
});
