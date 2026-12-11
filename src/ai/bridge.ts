/**
 * Link to the WebCut helper running inside Claude Desktop (see mcp/).
 * The helper listens on ws://127.0.0.1:47621; this page connects to it and executes the editing tools
 * Claude calls, so the user can edit by chatting in Claude Desktop with their Claude plan, without an API key.
 */
import { project } from '../model/store';
import { runTool, isImage, IMAGE } from './tools';
import { chat } from './commands';

export const BRIDGE_PORT = 47621;
const URL_ = `ws://127.0.0.1:${BRIDGE_PORT}`;

export type BridgeStatus = 'off' | 'connecting' | 'connected';

type L = () => void;
class Bridge {
  status: BridgeStatus = 'off';
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer = 0;
  private wanted = false;
  private ls = new Set<L>();
  // consecutive calls from one Claude reply are grouped into one undo step
  private group: ReturnType<typeof project.mark> | null = null;
  private lastCall = 0;
  private queue: Promise<void> = Promise.resolve();

  subscribe = (l: L) => (this.ls.add(l), () => void this.ls.delete(l));
  private set(s: BridgeStatus) {
    if (this.status === s) return;
    this.status = s;
    this.ls.forEach((l) => l());
    if (s === 'connected') chat.push({ kind: 'info', text: 'Connected to Claude Desktop. Type your edits in Claude.' });
  }

  start() {
    this.wanted = true;
    if (!this.ws) this.connect();
  }
  stop() {
    this.wanted = false;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.set('off');
  }

  private connect() {
    if (!this.wanted) return;
    if (this.status !== 'connected') this.set('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(URL_);
    } catch {
      return this.again();
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      ws.send(JSON.stringify({ type: 'hello', app: 'webcut', version: 1 }));
      this.set('connected');
    };
    ws.onmessage = (e) => {
      let msg: any;
      try { msg = JSON.parse(String(e.data)); } catch { return; }
      if (msg?.type === 'call') this.queue = this.queue.then(() => this.handle(ws, msg));
      else if (msg?.type === 'replaced') { this.wanted = false; chat.push({ kind: 'info', text: 'Claude Desktop is now linked to WebCut in another tab.' }); }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      if (this.status === 'connected') chat.push({ kind: 'info', text: 'Disconnected from Claude Desktop.' });
      if (this.wanted) { this.set('connecting'); this.again(); } else this.set('off');
    };
    ws.onerror = () => {};
  }
  private again() {
    clearTimeout(this.timer);
    this.retry = Math.min(this.retry + 1, 6);
    this.timer = window.setTimeout(() => this.connect(), 1000 * this.retry);
  }

  private async handle(ws: WebSocket, msg: { id: string; name: string; args: Record<string, unknown> }) {
    const now = Date.now();
    if (!this.group || now - this.lastCall > 4000) this.group = project.mark();
    let reply: Record<string, unknown>;
    try {
      const out = await runTool(msg.name, msg.args ?? {});
      reply = isImage(out)
        ? { id: msg.id, ok: true, image: { data: out[IMAGE], mimeType: out.mediaType }, result: { time: out.time, width: out.width, height: out.height } }
        : { id: msg.id, ok: true, result: out ?? { ok: true } };
      if (msg.name !== 'get_project_state' && msg.name !== 'get_preview_image') chat.push({ kind: 'step', text: `Claude: ${msg.name.replace(/_/g, ' ')}`, ok: true });
    } catch (e: any) {
      reply = { id: msg.id, ok: false, error: String(e?.message || e) };
      chat.push({ kind: 'step', text: `Claude: ${msg.name.replace(/_/g, ' ')} — ${e?.message || e}`, ok: false });
    }
    project.squash(this.group);
    this.lastCall = Date.now();
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(reply));
  }
}

export const bridge = new Bridge();
