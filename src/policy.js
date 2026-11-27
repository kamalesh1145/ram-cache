'use strict';
/**
 * Decides when to clear the cache automatically and when to warn about real memory pressure.
 * No VS Code APIs here, so it can be unit-tested with plain Node.
 *
 *  'clear' when RAM incl. cache >= threshold for 2 samples in a row, at least minCacheBytes of
 *          cache would be freed, auto clear is enabled and the cooldown has passed.
 *  'warn'  when memory used by programs (cache excluded) >= pressureThreshold for 3 samples in a
 *          row (clearing the cache cannot help then), at most once per warnCooldownMs.
 */
class AutoPolicy {
  constructor(getConfig) {
    this.getConfig = getConfig;
    this.overCount = 0;
    this.pressureCount = 0;
    this.lastClear = -Infinity;
    this.lastWarn = -Infinity;
  }

  decide(s, now = Date.now()) {
    const c = this.getConfig();
    this.overCount = s.withCachePct >= c.threshold ? this.overCount + 1 : 0;
    this.pressureCount = s.usedPct >= c.pressureThreshold ? this.pressureCount + 1 : 0;
    if (c.autoEnabled && this.overCount >= 2 && s.cache >= c.minCacheBytes && now - this.lastClear >= c.cooldownMs) {
      this.lastClear = now;
      this.overCount = 0;
      return 'clear';
    }
    if (this.pressureCount >= 3 && now - this.lastWarn >= c.warnCooldownMs) {
      this.lastWarn = now;
      return 'warn';
    }
    return null;
  }
}

module.exports = { AutoPolicy };
