/*
 * Turns raw button down/up events into gestures with exact, configurable timing:
 *   click  - one press (reported once the double-press window has passed)
 *   double - a second press starting within `doubleMs` (default 600 ms) of the first release
 *   hold   - button kept down for `holdMs` (reported while still held, no need to let go)
 *   longhold - still held after `longHoldMs` (default 10 s); a 'hold' has already been reported by then
 * One detector instance per physical button.
 */
'use strict';
class GestureDetector {
  constructor(onGesture, { doubleMs = 600, holdMs = 1000, longHoldMs = 10000 } = {}) {
    this.onGesture = onGesture; this.doubleMs = doubleMs; this.holdMs = holdMs; this.longHoldMs = longHoldMs; this.longTimer = null;
    this.down = false; this.presses = 0; this.holdTimer = null; this.clickTimer = null; this.swallowUp = false;
  }
  setTiming({ doubleMs, holdMs, longHoldMs }) { if (doubleMs) this.doubleMs = doubleMs; if (holdMs) this.holdMs = holdMs; if (longHoldMs) this.longHoldMs = longHoldMs; }
  press() {
    if (this.down) return;
    this.down = true;
    clearTimeout(this.clickTimer);
    if (this.presses === 1) {          // second press inside the window → double
      this.presses = 0; this.swallowUp = true;
      this.onGesture('double');
      return;
    }
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null; this.presses = 0; this.swallowUp = true; this.onGesture('hold');
      this.longTimer = setTimeout(() => { this.longTimer = null; if (this.down) this.onGesture('longhold'); }, Math.max(0, this.longHoldMs - this.holdMs));
    }, this.holdMs);
  }
  release() {
    if (!this.down) return;
    this.down = false;
    clearTimeout(this.longTimer); this.longTimer = null;
    if (this.swallowUp) { this.swallowUp = false; return; }
    clearTimeout(this.holdTimer); this.holdTimer = null;
    this.presses = 1;
    this.clickTimer = setTimeout(() => { this.presses = 0; this.onGesture('click'); }, this.doubleMs);
  }
}
module.exports = { GestureDetector };
