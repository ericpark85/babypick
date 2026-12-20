// A stand-in for BytePlus ModelArk's video task and image APIs, for local tests of AI 스튜디오.
// Run: node tests/mock-ark.mjs [port] [video-file]; then start wrangler dev with
//   --var ARK_API_KEY:test --var ARK_BASE:http://127.0.0.1:<port>/api/v3
// A prompt about sleeping fails like a content-policy rejection, so the failure path can be tested.
import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.argv[2] || 8813);
const file = process.argv[3];
const tasks = new Map();
const taskLog = []; // what each video request asked for (GET /tasks/log)
const pays = new Map();
const cancels = [];
let lastImage = null; // the main photo of the last image request, served back as the 'edited' picture
const images = [];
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
  if (req.url === '/image.jpg' && lastImage) return send(200, lastImage.bytes, lastImage.mime);
  if (req.method === 'GET' && req.url === '/images/log') return send(200, { images });
  if (req.method === 'GET' && req.url === '/tasks/log') return send(200, { tasks: taskLog });
  if (req.headers.authorization !== 'Bearer test') return send(401, { error: { code: 'AuthenticationError' } });
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    if (req.method === 'POST' && req.url === '/api/v3/contents/generations/tasks') {
      const j = JSON.parse(body || '{}');
      const img = j.content?.find((c) => c.type === 'image_url')?.image_url?.url || '';
      if (!j.model || !img.startsWith('data:image/') || !(Number.isInteger(j.duration) && j.duration >= 2 && j.duration <= 12) || j.watermark !== false) return send(400, { error: { code: 'InvalidParameter' } });
      const id = 'cgt-mock-' + (tasks.size + 1);
      tasks.set(id, { polls: 0, fail: /sleeping/.test(j.content[0].text) });
      taskLog.push({ id, model: j.model, resolution: j.resolution, audio: 'generate_audio' in j });
      console.log('create', id, j.model, j.resolution, Math.round(img.length / 1024) + 'KB', JSON.stringify(j.content[0].text || ''));
      return send(200, { id });
    }
    // Seedream stand-in: answers right away with the main photo; a prompt saying 'fail-me' is refused like a
    // content-policy rejection
    if (req.method === 'POST' && req.url === '/api/v3/images/generations') {
      const j = JSON.parse(body || '{}');
      const list = Array.isArray(j.image) ? j.image : [j.image];
      if (!j.model || !j.prompt || !list.every((x) => typeof x === 'string' && x.startsWith('data:image/')) || !/^\d+x\d+$/.test(j.size || '')) return send(400, { error: { code: 'InvalidParameter' } });
      images.push({ model: j.model, size: j.size, refs: list.length, prompt: j.prompt });
      console.log('image', j.model, j.size, list.length, 'photo(s):', j.prompt.slice(0, 120));
      if (/fail-me/.test(j.prompt)) return send(400, { error: { code: 'OutputImageSensitiveContentDetected', message: 'mock' } });
      const [, mime, b64] = list[0].match(/^data:([^;]+);base64,(.*)$/);
      lastImage = { mime, bytes: Buffer.from(b64, 'base64') };
      return send(200, { model: j.model, data: [{ url: `http://127.0.0.1:${port}/image.jpg`, size: j.size }], usage: { generated_images: 1 } });
    }
    if (req.method === 'GET' && req.url.startsWith('/api/v3/contents/generations/tasks?')) return send(200, { items: [], total: tasks.size });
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
