/*
 * Minimal client for Flic's official Linux daemon "flicd"
 * (https://github.com/50ButtonsEach/fliclib-linux-hci) — supports Flic 1 and Flic 2.
 * flicd owns the Pi's Bluetooth adapter and exposes a TCP protocol on port 5551.
 *
 * Emits:
 *   'raw'     ({ addr, down, queued, ageMs })   button pressed / released (we time gestures ourselves)
 *   'button'  ({ addr, click: 'click'|'double'|'hold', queued, ageMs })   flicd's own gesture timing (unused)
 *   'status'  ({ connected, buttons:[addr], error })
 *   'buttonStatus' ({ addr, status: 'disconnected'|'connected'|'ready' })
 *   'wizard'  ({ state: 'found'|'connected'|'done'|'failed', addr?, name?, result? })
 *   'battery' ({ addr, percent })
 */
'use strict';
const net = require('net');
const EventEmitter = require('events');

const CMD = { GetInfo: 0, CreateConnectionChannel: 3, CreateScanWizard: 9, CancelScanWizard: 10, DeleteButton: 11, CreateBatteryStatusListener: 12 };
const EVT = {
  ButtonUpOrDown: 4,
  CreateConnectionChannelResponse: 1, ConnectionStatusChanged: 2, ConnectionChannelRemoved: 3,
  ButtonSingleOrDoubleClickOrHold: 7, NewVerifiedButton: 8, GetInfoResponse: 9,
  ScanWizardFoundPrivateButton: 15, ScanWizardFoundPublicButton: 16, ScanWizardButtonConnected: 17,
  ScanWizardCompleted: 18, ButtonDeleted: 19, BatteryStatus: 20,
};
const CLICK = { 3: 'click', 4: 'double', 5: 'hold' };
const WIZARD_RESULT = ['success', 'cancelled by user', 'failed timeout', 'button is private', 'bluetooth unavailable', 'internet backend error', 'invalid data', 'could not connect', 'button already connected to other device'];

function addrToStr(buf, off) {
  const p = [];
  for (let i = 5; i >= 0; i--) p.push(buf[off + i].toString(16).padStart(2, '0'));
  return p.join(':');
}
function strToAddr(str) {
  const b = Buffer.alloc(6);
  const p = str.split(':');
  for (let i = 0; i < 6; i++) b[5 - i] = parseInt(p[i], 16);
  return b;
}

class FlicClient extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 5551 } = {}) {
    super();
    this.host = host; this.port = port;
    this.sock = null; this.buf = Buffer.alloc(0);
    this.nextConn = 1; this.channels = new Map(); // connId -> addr
    this.addrChannel = new Map();
    this.buttons = new Set(); this.connected = false; this.stopped = false;
    this.wizardId = 0; this.batteryId = 1000;
  }

  start() { this.stopped = false; this._connect(); return this; }
  stop() { this.stopped = true; if (this.sock) this.sock.destroy(); }

  _connect() {
    const sock = net.connect(this.port, this.host);
    this.sock = sock;
    sock.on('connect', () => {
      this.connected = true; this.buf = Buffer.alloc(0);
      this.channels.clear(); this.addrChannel.clear();
      this._send(CMD.GetInfo, Buffer.alloc(0));
      this.emit('status', { connected: true, buttons: [...this.buttons] });
    });
    sock.on('data', (d) => this._onData(d));
    const retry = (err) => {
      if (this.connected || err) this.emit('status', { connected: false, buttons: [...this.buttons], error: err ? err.code || err.message : 'closed' });
      this.connected = false;
      if (!this.stopped) setTimeout(() => this._connect(), 5000);
    };
    sock.on('error', (e) => { sock.destroy(); retry(e); });
    sock.on('close', () => { if (this.sock === sock && this.connected) retry(); });
  }

  _send(op, payload) {
    if (!this.sock || !this.connected) return false;
    const hdr = Buffer.alloc(3);
    hdr.writeUInt16LE(payload.length + 1, 0); hdr[2] = op;
    this.sock.write(Buffer.concat([hdr, payload]));
    return true;
  }

  _onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 2) {
      const len = this.buf.readUInt16LE(0);
      if (this.buf.length < 2 + len) break;
      const pkt = this.buf.subarray(2, 2 + len);
      this.buf = this.buf.subarray(2 + len);
      try { this._onPacket(pkt[0], pkt.subarray(1)); } catch (e) { this.emit('error', e); }
    }
  }

  _listen(addr) {
    if (this.addrChannel.has(addr)) return;
    const id = this.nextConn++;
    const p = Buffer.alloc(13);
    p.writeUInt32LE(id, 0); strToAddr(addr).copy(p, 4); p[10] = 0; /* latency: normal */ p.writeInt16LE(511, 11); /* never auto-disconnect */
    this.channels.set(id, addr); this.addrChannel.set(addr, id);
    this._send(CMD.CreateConnectionChannel, p);
    const b = Buffer.alloc(10); const bid = this.batteryId++;
    b.writeUInt32LE(bid, 0); strToAddr(addr).copy(b, 4);
    this.channels.set(bid, addr);
    this._send(CMD.CreateBatteryStatusListener, b);
  }

  _onPacket(op, p) {
    switch (op) {
      case EVT.GetInfoResponse: {
        const n = p.readUInt16LE(13);
        for (let i = 0; i < n; i++) { const a = addrToStr(p, 15 + i * 6); this.buttons.add(a); this._listen(a); }
        this.emit('status', { connected: true, buttons: [...this.buttons] });
        break;
      }
      case EVT.NewVerifiedButton: {
        const a = addrToStr(p, 0); this.buttons.add(a); this._listen(a);
        this.emit('status', { connected: true, buttons: [...this.buttons] });
        break;
      }
      case EVT.ButtonUpOrDown: {
        const addr = this.channels.get(p.readUInt32LE(0));
        if (!addr || p[4] > 1) return;
        this.emit('raw', { addr, down: p[4] === 0, queued: !!p[5], ageMs: p.readUInt32LE(6) * 1000 });
        break;
      }
      case EVT.ButtonSingleOrDoubleClickOrHold: {
        const id = p.readUInt32LE(0); const addr = this.channels.get(id);
        const click = CLICK[p[4]]; if (!addr || !click) return;
        this.emit('button', { addr, click, queued: !!p[5], ageMs: p.readUInt32LE(6) * 1000 });
        break;
      }
      case EVT.ConnectionStatusChanged: {
        const addr = this.channels.get(p.readUInt32LE(0));
        if (addr) this.emit('buttonStatus', { addr, status: ['disconnected', 'connected', 'ready'][p[4]] || 'unknown' });
        break;
      }
      case EVT.CreateConnectionChannelResponse: {
        const addr = this.channels.get(p.readUInt32LE(0));
        if (addr && p[4] !== 0) this.emit('buttonStatus', { addr, status: 'error' });
        break;
      }
      case EVT.ButtonDeleted: {
        const a = addrToStr(p, 0); this.buttons.delete(a);
        const id = this.addrChannel.get(a); this.addrChannel.delete(a); if (id) this.channels.delete(id);
        this.emit('status', { connected: true, buttons: [...this.buttons] });
        break;
      }
      case EVT.BatteryStatus: {
        const addr = this.channels.get(p.readUInt32LE(0));
        if (addr) this.emit('battery', { addr, percent: p.readInt32LE(4) });
        break;
      }
      case EVT.ScanWizardFoundPrivateButton: this.emit('wizard', { state: 'private' }); break;
      case EVT.ScanWizardFoundPublicButton: {
        const addr = addrToStr(p, 4); const nl = p[10];
        this.emit('wizard', { state: 'found', addr, name: p.subarray(11, 11 + nl).toString() });
        break;
      }
      case EVT.ScanWizardButtonConnected: this.emit('wizard', { state: 'connected' }); break;
      case EVT.ScanWizardCompleted: {
        const r = p[4];
        this.emit('wizard', { state: r === 0 ? 'done' : 'failed', result: WIZARD_RESULT[r] || String(r) });
        break;
      }
    }
  }

  /** Start pairing: user holds a new button for ~7 seconds. */
  pair() {
    const p = Buffer.alloc(4); p.writeUInt32LE(++this.wizardId, 0);
    return this._send(CMD.CreateScanWizard, p);
  }
  cancelPair() { const p = Buffer.alloc(4); p.writeUInt32LE(this.wizardId, 0); return this._send(CMD.CancelScanWizard, p); }
  forget(addr) { return this._send(CMD.DeleteButton, strToAddr(addr)); }
}

module.exports = { FlicClient, addrToStr, strToAddr };
