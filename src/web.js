// A page for your own network: the live session, and the saved history by day.
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { isIP } from 'node:net';

const PAGE = readFileSync(new URL('./page.html', import.meta.url));
const MAX_VIEWERS = 20;
const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

/** Local names only, so a public domain or another website can't be pointed at this page. */
export function localHost(header = '') {
  const host = header.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return isIP(host) !== 0 || /^[a-z0-9-]+(\.(local|lan|home|home\.arpa|internal))?$/.test(host);
}

export class Web {
  constructor(getState, history) {
    this.getState = getState;
    this.history = history;
    this.viewers = new Set();
    this.last = '';
    this.server = http.createServer((request, response) => this.answer(request, response));
    this.timer = setInterval(() => this.push(), 1000);
    this.timer.unref();
  }

  listen(port) {
    this.server.on('error', (e) => console.error(`Live page is unavailable: ${e.message}`));
    this.server.listen(port, () => console.log(`Live page is on port ${this.server.address().port}`));
    return this;
  }

  answer({ method, url, headers }, response) {
    const send = (status, type, body) => response.writeHead(status, { ...HEADERS, 'content-type': type }).end(body);
    if (!localHost(headers.host)) return send(403, 'text/plain', 'Open this page by IP address or local name.');
    if (method !== 'GET') return send(405, 'text/plain', 'Not allowed');
    if (url === '/') return send(200, 'text/html; charset=utf-8', PAGE);
    if (url === '/history') return send(200, 'application/json', JSON.stringify(this.history.index()));
    const [, day] = /^\/history\/(\d{4}-\d\d-\d\d)$/.exec(url) ?? [];
    const sessions = day && this.history.day(day);
    if (sessions) return send(200, 'application/json', JSON.stringify(sessions));
    const [, reportDay] = /^\/report\/(\d{4}-\d\d-\d\d)$/.exec(url) ?? [];
    const report = reportDay && this.history.report(reportDay);
    if (report) {
      response.setHeader('content-disposition', `attachment; filename="memebot-${reportDay}.json"`);
      return send(200, 'application/json', JSON.stringify(report, null, 2));
    }
    const [, file, ext] = /^\/meme\/(\d+\.(jpg|png|webp))$/.exec(url) ?? [];
    if (file) return this.picture(file, ext, response, send);
    if (url !== '/events') return send(404, 'text/plain', 'Not found');
    if (this.viewers.size >= MAX_VIEWERS) return send(503, 'text/plain', 'Too many viewers');
    response.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify(this.getState())}\n\n`);
    this.viewers.add(response);
    return response.on('close', () => this.viewers.delete(response));
  }

  picture(file, ext, response, send) {
    let data = null;
    try { data = this.history.picture(file); } catch { /* deleted by hand */ }
    if (!data) return send(404, 'text/plain', 'Not found');
    return response.writeHead(200, {
      ...HEADERS, 'content-type': `image/${ext === 'jpg' ? 'jpeg' : ext}`, 'cache-control': 'private, max-age=31536000, immutable',
    }).end(data);
  }

  push() {
    if (!this.viewers.size) return;
    const state = JSON.stringify(this.getState());
    if (state === this.last) return;
    this.last = state;
    for (const viewer of this.viewers) viewer.write(`data: ${state}\n\n`);
  }

  close() {
    clearInterval(this.timer);
    this.server.close();
    this.server.closeAllConnections();
  }
}
