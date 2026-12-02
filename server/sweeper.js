'use strict';

/**
 * Periodic idle-room sweeper. Rooms with no participants for > idleMs are purged from the store.
 * Timer is unref'd and stopped by stop(). `setIntervalFn`/`clearIntervalFn` are injectable for tests.
 */
function createSweeper({ store, logger, idleMs, intervalMs = 60_000, onPurged, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let timer = null;
  let running = false;

  async function runOnce() {
    if (running) return [];
    running = true;
    try {
      const purged = await store.sweepIdle({ idleMs });
      if (purged.length) {
        logger.info({ count: purged.length }, 'idle rooms purged');
        if (onPurged) for (const id of purged) onPurged(id);
      }
      return purged;
    } catch (err) {
      logger.warn({ err: err.message }, 'idle room sweep failed');
      return [];
    } finally {
      running = false;
    }
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      timer = setIntervalFn(runOnce, intervalMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    stop() {
      if (timer) clearIntervalFn(timer);
      timer = null;
    },
  };
}

module.exports = { createSweeper };
