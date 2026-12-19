// babypick.net forwarder. Runs in the Cloudflare account that owns babypick.net (custom domains babypick.net and
// www.babypick.net) until the domain can move to the account that runs BabyPick; then delete it and attach the
// domain to the main worker directly. The main worker trusts x-bp-* only when CF-Worker is babypick.net.
const ORIGIN = 'https://babypick.prototie-ent.workers.dev';

export default {
  async fetch(req) {
    const u = new URL(req.url);
    const h = new Headers(req.headers);
    h.set('x-bp-host', u.hostname);
    h.set('x-bp-ip', req.headers.get('cf-connecting-ip') || '');
    return fetch(ORIGIN + u.pathname + u.search, { method: req.method, headers: h, body: req.body, redirect: 'manual' });
  },
};
