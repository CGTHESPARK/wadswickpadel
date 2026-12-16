/* Wadswick Padel – UniFi Protect client, for the coach's instant replay.
   Logs in to the UniFi console with a local (view-only) user, lists cameras and exports short MP4 clips.
   The console normally uses a self-signed certificate, so certificate checks are skipped for this one address only. */
'use strict';
const https = require('https');
const http = require('http');

class Protect {
  constructor(opts) { this.set(opts); }
  set({ host, username, password }) {
    const h = String(host || '').trim().replace(/\/+$/, '');
    this.base = h ? (/^https?:\/\//.test(h) ? h : 'https://' + h) : '';
    this.username = username || ''; this.password = password || '';
    this.cookie = null; this.csrf = null;
  }
  ready() { return !!(this.base && this.username && this.password); }

  raw(method, path, body, { timeout = 15000 } = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(this.base + path), mod = u.protocol === 'http:' ? http : https;
      const headers = { Accept: '*/*' };
      if (this.cookie) headers.Cookie = this.cookie;
      if (this.csrf) headers['X-CSRF-Token'] = this.csrf;
      let data = null;
      if (body) { data = Buffer.from(JSON.stringify(body)); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
      const req = mod.request(u, { method, headers, rejectUnauthorized: false, timeout }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('timeout', () => req.destroy(new Error('the UniFi console did not answer in time')));
      req.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' || e.code === 'ENOTFOUND' ? `can't reach the UniFi console at ${this.base}` : e.message)));
      if (data) req.write(data);
      req.end();
    });
  }
  async login() {
    if (!this.ready()) throw new Error('UniFi Protect is not set up yet (Settings → CCTV replay)');
    this.cookie = null; this.csrf = null;
    const r = await this.raw('POST', '/api/auth/login', { username: this.username, password: this.password, rememberMe: true });
    if (r.status === 401 || r.status === 403) throw new Error('the UniFi console rejected the username or password');
    if (r.status !== 200) throw new Error(`UniFi login failed (${r.status})`);
    const sc = [].concat(r.headers['set-cookie'] || []).map((c) => c.split(';')[0]).filter((c) => /^TOKEN=/.test(c));
    if (!sc.length) throw new Error('UniFi login gave no session — is this a UniFi OS console?');
    this.cookie = sc.join('; ');
    this.csrf = r.headers['x-updated-csrf-token'] || r.headers['x-csrf-token'] || null;
  }
  async get(path, opts) {
    if (!this.cookie) await this.login();
    let r = await this.raw('GET', path, null, opts);
    if (r.status === 401) { await this.login(); r = await this.raw('GET', path, null, opts); }
    if (r.headers['x-updated-csrf-token']) this.csrf = r.headers['x-updated-csrf-token'];
    return r;
  }
  async cameras() {
    const r = await this.get('/proxy/protect/api/cameras');
    if (r.status !== 200) throw new Error(`couldn't list cameras (${r.status}) — does this user have Protect access?`);
    return JSON.parse(r.body.toString()).map((c) => ({ id: c.id, name: c.name || c.type || c.id, connected: c.state === 'CONNECTED' || c.isConnected !== false }));
  }
  // MP4 of one camera between two times (ms). channel 0 = full quality, 1 = medium, 2 = low.
  async clip(camera, start, end, channel = 1) {
    const q = `camera=${encodeURIComponent(camera)}&start=${Math.round(start)}&end=${Math.round(end)}&channel=${channel}`;
    const r = await this.get('/proxy/protect/api/video/export?' + q, { timeout: 60000 });
    if (r.status !== 200) throw new Error(`the camera clip couldn't be fetched (${r.status})`);
    if (r.body.length < 2000) throw new Error('the camera returned an empty clip — the footage may not be recorded yet');
    return r.body;
  }
}
module.exports = { Protect };
