// A stand-in for BytePlus ModelArk's video task API, for local tests of AI베베 스튜디오.
// Run: node tests/mock-ark.mjs [port] [video-file]; then start wrangler dev with
//   --var ARK_API_KEY:test --var ARK_BASE:http://127.0.0.1:<port>/api/v3
// A prompt about sleeping fails like a content-policy rejection, so the failure path can be tested.
import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.argv[2] || 8813);
const file = process.argv[3];
const tasks = new Map();
const pays = new Map();
const cancels = [];
http.createServer((req, res) => {
  const send = (code, obj, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj)); };
  if (req.url === '/video.mp4') return send(200, file && fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(2_300_000, 7), file?.endsWith('.webm') ? 'video/webm' : 'video/mp4');
  if (req.method === 'POST' && req.url === '/upload' && file) { // lets a test page hand over a real video to serve
    const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { fs.writeFileSync(file, Buffer.concat(parts)); send(200, { ok: true }); }); return;
  }
  // PortOne V2 stand-in: a test first says what a payment looks like (POST /portone/set), then the app asks
  if (req.method === 'POST' && req.url === '/portone/set') {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { const j = JSON.parse(b); pays.set(j.id, j); send(200, { ok: true }); }); return;
  }
  const pm = req.url.match(/^\/payments\/([^/]+)(\/cancel)?$/);
  if (pm) {
    if (req.headers.authorization !== 'PortOne test') return send(401, { type: 'UNAUTHORIZED' });
    const p = pays.get(decodeURIComponent(pm[1]));
    if (!p) return send(404, { type: 'PAYMENT_NOT_FOUND' });
    if (pm[2]) { p.status = 'CANCELLED'; cancels.push(p.id); return send(200, { cancellation: { status: 'SUCCEEDED' } }); }
    return send(200, { id: p.id, status: p.status, amount: { total: p.amount }, currency: 'KRW' });
  }
  if (req.method === 'GET' && req.url === '/portone/cancels') return send(200, { cancels });
  if (req.headers.authorization !== 'Bearer test') return send(401, { error: { code: 'AuthenticationError' } });
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    if (req.method === 'POST' && req.url === '/api/v3/contents/generations/tasks') {
      const j = JSON.parse(body || '{}');
      const img = j.content?.find((c) => c.type === 'image_url')?.image_url?.url || '';
      if (!j.model || !img.startsWith('data:image/') || j.duration !== 5) return send(400, { error: { code: 'InvalidParameter' } });
      const id = 'cgt-mock-' + (tasks.size + 1);
      tasks.set(id, { polls: 0, fail: /sleeping/.test(j.content[0].text) });
      console.log('create', id, j.model, j.resolution, Math.round(img.length / 1024) + 'KB');
      return send(200, { id });
    }
    const m = req.url.match(/^\/api\/v3\/contents\/generations\/tasks\/(.+)$/);
    if (req.method === 'GET' && m) {
      const t = tasks.get(m[1]);
      if (!t) return send(404, { error: { code: 'NotFound' } });
      t.polls++;
      if (t.polls < 2) return send(200, { id: m[1], status: 'running' });
      if (t.fail) return send(200, { id: m[1], status: 'failed', error: { code: 'InputImageSensitiveContentDetected', message: 'mock' } });
      return send(200, { id: m[1], status: 'succeeded', content: { video_url: `http://127.0.0.1:${port}/video.mp4` } });
    }
    send(404, {});
  });
}).listen(port, '127.0.0.1', () => console.log('mock ark on', port));
