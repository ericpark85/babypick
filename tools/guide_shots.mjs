// capture app screens at 390px from the local dev server via Chrome DevTools Protocol
// usage: node tools/guide_shots.mjs <abs out dir> "<bp_tokens JSON from a signed-in local test account>"  (dev server on 8800); then print /guide/ to PDF with headless Chrome
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
const [, , outDir, tokens] = process.argv;
mkdirSync(outDir, { recursive: true });
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=9333', '--user-data-dir=' + outDir + '/../profile', '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 40; i++) { try { targets = await (await fetch('http://127.0.0.1:9333/json')).json(); break; } catch { await sleep(250); } }
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true })).result?.result?.value;
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }); writeFileSync(`${outDir}/${name}.jpg`, Buffer.from(r.result.data, 'base64')); console.log('shot', name); };
const go = async (hash, wait = 2500) => { await ev(`location.hash=${JSON.stringify(hash)}; window.scrollTo(0,0)`); await sleep(wait); };
// signed out: the sign-in screen
await send('Page.navigate', { url: 'http://127.0.0.1:8800/app/' }); await sleep(3000);
await ev('localStorage.clear(); location.reload()'); await sleep(3000); await ev("document.querySelector('.join-toggle')?.click(); document.activeElement?.blur()"); await sleep(500); await shot('00-login');
await ev('sessionStorage.clear()'); await ev(`localStorage.setItem('bp_tokens', ${JSON.stringify(tokens)}); localStorage.setItem('bp_home_mode','board'); location.hash='#today'; location.reload()`); await sleep(4500);
await shot('01-home');
await ev(`document.querySelector('.rec-grid').scrollIntoView({block:'start'}); window.scrollBy(0,-70)`); await sleep(700); await shot('02-record');
await ev(`document.querySelector('.rec.feed').click()`); await sleep(1500); await shot('03-feed-sheet');
await ev(`document.querySelector('.sheet .x, .sheet button[aria-label="닫기"]')?.click(); [...document.querySelectorAll('.sheet button')].find(b=>b.textContent.trim()==='✕')?.click()`); await sleep(800);
await ev(`document.querySelector('.menu-grid').scrollIntoView({block:'end'}); window.scrollBy(0,90)`); await sleep(700); await shot('04-menu');
await ev(`localStorage.setItem('bp_home_mode','sitter'); location.reload()`); await sleep(4500); await shot('05-sitter');
await ev(`localStorage.setItem('bp_home_mode','board')`);
const mask = "(()=>{const w=document.createTreeWalker(document.body,4);let n;while(n=w.nextNode())if(n.nodeValue.includes('@example.com'))n.nodeValue='haneul.mom@example.com'})()";
for (const [h, n] of [['#weekly', '06-report'], ['#feedlog', '07-feedlog'], ['#info', '08-info'], ['#calendar', '09-calendar'], ['#local', '10-local'], ['#market', '11-market'], ['#growth', '12-growth'], ['#more', '13-more']]) { await go(h, 3000); await ev(mask); await shot(n); }
ws.close(); chrome.kill();
