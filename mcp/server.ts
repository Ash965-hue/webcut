/**
 * WebCut helper for Claude Desktop (an MCP server).
 *
 * Claude Desktop starts this program. It exposes WebCut's editing tools to Claude and forwards each call to the
 * WebCut page open in the browser, which connects to ws://127.0.0.1:47621 when "Claude Desktop" is chosen in its
 * command settings. Nothing leaves the computer except what Claude Desktop itself sends to Claude.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WebSocketServer, WebSocket } from 'ws';
import { TOOLS } from '../src/ai/toolDefs';

const PORT = Number(process.env.WEBCUT_PORT || 47621);
const APP_URL = process.env.WEBCUT_URL || 'https://ash965-hue.github.io/webcut/';
const ALLOWED = (process.env.WEBCUT_ORIGINS || 'https://ash965-hue.github.io').split(',').map((s) => s.trim()).filter(Boolean);
const log = (...a: unknown[]) => console.error('[webcut]', ...a);

function originOk(origin: string | undefined) {
  if (!origin) return false;
  if (ALLOWED.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return (u.hostname === 'localhost' || u.hostname === '127.0.0.1') && (u.protocol === 'http:' || u.protocol === 'https:');
  } catch {
    return false;
  }
}

/* ---------------- browser link ---------------- */
let page: WebSocket | null = null;
let listenError = '';
let seq = 0;
const pending = new Map<string, { resolve: (v: any) => void; timer: NodeJS.Timeout }>();
const waiters = new Set<() => void>();

const wss = new WebSocketServer({ host: '127.0.0.1', port: PORT, verifyClient: (info: { origin: string }) => originOk(info.origin), maxPayload: 32 * 1024 * 1024 });
wss.on('listening', () => log(`waiting for WebCut on ws://127.0.0.1:${PORT}`));
wss.on('error', (e: NodeJS.ErrnoException) => {
  listenError = e.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use, probably by another copy of this helper. Quit Claude Desktop completely (also from the system tray) and open it again.`
    : `The WebCut helper could not start its local link: ${e.message}`;
  log(listenError);
});
wss.on('connection', (ws) => {
  if (page && page !== ws) {
    try { page.send(JSON.stringify({ type: 'replaced' })); page.close(); } catch { /* ignore */ }
  }
  page = ws;
  log('WebCut connected');
  waiters.forEach((w) => w());
  waiters.clear();
  ws.on('message', (data) => {
    let msg: any;
    try { msg = JSON.parse(String(data)); } catch { return; }
    const p = msg?.id && pending.get(msg.id);
    if (p) {
      clearTimeout(p.timer);
      pending.delete(msg.id);
      p.resolve(msg);
    }
  });
  ws.on('close', () => {
    if (page === ws) page = null;
    log('WebCut disconnected');
  });
});

function waitForPage(ms: number) {
  if (page) return Promise.resolve(true);
  return new Promise<boolean>((res) => {
    const done = () => { clearTimeout(t); res(true); };
    const t = setTimeout(() => { waiters.delete(done); res(false); }, ms);
    waiters.add(done);
  });
}

async function callPage(name: string, args: unknown): Promise<any> {
  if (listenError) throw new Error(listenError);
  if (!(await waitForPage(8000)))
    throw new Error(
      `WebCut is not connected. Ask the user to open WebCut (${APP_URL}) in Chrome or Edge, click the command box at the top, click ⚙ and choose "Claude Desktop". ` +
        'If the browser asks to allow access to apps on this device, they should click Allow.',
    );
  const id = String(++seq);
  const ws = page!;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('WebCut did not answer within 15 minutes.')); }, 15 * 60 * 1000);
    pending.set(id, { resolve, timer });
    ws.send(JSON.stringify({ type: 'call', id, name, args }), (err) => {
      if (err) { clearTimeout(timer); pending.delete(id); reject(new Error('Lost the connection to WebCut. Ask the user to check the WebCut tab is open.')); }
    });
  });
}

/* ---------------- MCP server ---------------- */
const server = new Server(
  { name: 'webcut', version: '1.0.0' },
  {
    capabilities: { tools: {} },
    instructions: `These tools edit the video project open in WebCut, a browser video editor (${APP_URL}), live.
The user sees every change immediately in their browser; consecutive tool calls are undone together with one Ctrl+Z in WebCut.
Start by calling get_project_state to see the clips, tracks and media (media must already be imported in WebCut: ask the user to drag files into WebCut if something is missing; files attached in this chat cannot be sent to WebCut).
Times are timeline seconds. Video tracks stack (higher tracks draw on top); videos with sound have linked audio clips that follow split/move/trim/delete/speed.
Clip ids change after splits, silence removal and scene detection, so call get_project_state again before reusing ids.
"Selected"/"this clip" means the selection in the project state; "here"/"now" means the playhead.
Use get_preview_image to check composition, text placement or colors when that matters. Pick sensible defaults rather than asking, and finish with a one- or two-sentence summary of what changed.`,
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  if (!TOOLS.some((t) => t.name === name)) return { content: [{ type: 'text', text: `Unknown tool ${name}` }], isError: true };
  try {
    const r = await callPage(name, args ?? {});
    if (!r.ok) return { content: [{ type: 'text', text: String(r.error) }], isError: true };
    const content: any[] = [];
    if (r.image) content.push({ type: 'image', data: r.image.data, mimeType: r.image.mimeType });
    content.push({ type: 'text', text: JSON.stringify(r.result ?? { ok: true }) });
    return { content };
  } catch (e: any) {
    return { content: [{ type: 'text', text: String(e?.message || e) }], isError: true };
  }
});

server.connect(new StdioServerTransport()).then(
  () => log('ready'),
  (e) => { log('failed to start', e); process.exit(1); },
);
