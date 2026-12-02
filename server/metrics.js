'use strict';
/** Zero-dependency Prometheus text-format registry (counters, gauges, histograms, scrape-time collectors). */

const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const fmtNum = (n) => (Number.isFinite(n) ? String(n) : n > 0 ? '+Inf' : n < 0 ? '-Inf' : 'NaN');

function createMetrics({ prefix = 'td_' } = {}) {
  const families = [];
  const collectors = [];

  function labelStr(names, values, extra) {
    const parts = [];
    for (let i = 0; i < names.length; i++) parts.push(`${names[i]}="${esc(values[i])}"`);
    if (extra) parts.push(extra);
    return parts.length ? `{${parts.join(',')}}` : '';
  }

  function counter(name, help, labelNames = []) {
    const full = prefix + name;
    const series = new Map(); // key -> {values, v}
    const children = new Map();
    const fam = {
      render(out) {
        out.push(`# HELP ${full} ${help}`, `# TYPE ${full} counter`);
        for (const s of series.values()) out.push(`${full}${labelStr(labelNames, s.values)} ${fmtNum(s.v)}`);
      },
    };
    families.push(fam);
    const api = {
      /** Memoised child: hot paths hold on to it and call .inc() (no allocation). */
      child(...values) {
        const key = values.join('\u0001');
        let c = children.get(key);
        if (!c) {
          const s = { values, v: 0 };
          series.set(key, s);
          c = { inc: (n = 1) => { s.v += n; } };
          children.set(key, c);
        }
        return c;
      },
      inc(values = [], n = 1) {
        api.child(...values).inc(n);
      },
      get(...values) {
        const s = series.get(values.join('\u0001'));
        return s ? s.v : 0;
      },
    };
    return api;
  }

  function gauge(name, help, labelNames = []) {
    const full = prefix + name;
    let series = new Map();
    families.push({
      render(out) {
        out.push(`# HELP ${full} ${help}`, `# TYPE ${full} gauge`);
        for (const s of series.values()) out.push(`${full}${labelStr(labelNames, s.values)} ${fmtNum(s.v)}`);
      },
    });
    return {
      set(values, v) {
        series.set(values.join('\u0001'), { values, v });
      },
      reset() {
        series = new Map();
      },
    };
  }

  function histogram(name, help, buckets, labelNames = []) {
    const full = prefix + name;
    const bounds = [...buckets].sort((a, b) => a - b);
    const series = new Map();
    const children = new Map();
    families.push({
      render(out) {
        out.push(`# HELP ${full} ${help}`, `# TYPE ${full} histogram`);
        for (const s of series.values()) {
          let cum = 0;
          for (let i = 0; i < bounds.length; i++) {
            cum += s.counts[i];
            out.push(`${full}_bucket${labelStr(labelNames, s.values, `le="${bounds[i]}"`)} ${cum}`);
          }
          out.push(`${full}_bucket${labelStr(labelNames, s.values, 'le="+Inf"')} ${s.count}`);
          out.push(`${full}_sum${labelStr(labelNames, s.values)} ${fmtNum(s.sum)}`);
          out.push(`${full}_count${labelStr(labelNames, s.values)} ${s.count}`);
        }
      },
    });
    const api = {
      child(...values) {
        const key = values.join('\u0001');
        let c = children.get(key);
        if (!c) {
          const s = { values, counts: new Array(bounds.length).fill(0), sum: 0, count: 0 };
          series.set(key, s);
          c = {
            observe(v) {
              s.sum += v;
              s.count += 1;
              for (let i = 0; i < bounds.length; i++) {
                if (v <= bounds[i]) { s.counts[i] += 1; return; }
              }
            },
          };
          children.set(key, c);
        }
        return c;
      },
      observe(values, v) {
        api.child(...values).observe(v);
      },
    };
    return api;
  }

  return {
    counter,
    gauge,
    histogram,
    /** fn runs (and may be async) before every render; it should .set()/.reset() gauges. */
    addCollector(fn) {
      collectors.push(fn);
    },
    async render() {
      for (const c of collectors) {
        try {
          await c();
        } catch {
          /* a failing collector must not break the scrape */
        }
      }
      const out = [];
      for (const f of families) f.render(out);
      return out.join('\n') + '\n';
    },
  };
}

/** The full metric set used by the backend. */
function createAppMetrics() {
  const m = createMetrics();
  return {
    registry: m,
    httpRequests: m.counter('http_requests_total', 'HTTP API requests', ['route', 'method', 'status']),
    httpDuration: m.histogram('http_request_duration_ms', 'HTTP API request duration in ms', [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000], ['route']),
    eventsRelayed: m.counter('socket_events_relayed_total', 'Socket events accepted and relayed, by event type', ['event']),
    eventsDropped: m.counter('socket_events_dropped_total', 'Socket events dropped, by reason', ['reason']),
    xirsysFetch: m.counter('xirsys_fetch_total', 'Xirsys ICE credential fetches', ['result']),
    rtt: m.histogram('qos_rtt_ms', 'Reported round-trip time (ms)', [25, 50, 100, 150, 250, 400, 600, 1000, 2000, 5000]),
    loss: m.histogram('qos_packet_loss_percent', 'Reported packet loss (%)', [0.1, 0.5, 1, 2, 5, 10, 20, 50, 100]),
    uplink: m.histogram('qos_uplink_kbps', 'Reported uplink bitrate (kbps)', [100, 250, 500, 1000, 2000, 4000, 8000, 16000]),
    gRooms: m.gauge('rooms_active', 'Rooms with at least one local participant'),
    gParticipants: m.gauge('participants', 'Local participants by role', ['role']),
    gSockets: m.gauge('sockets_connected', 'Connected Socket.IO sockets (this instance)'),
    gTier: m.gauge('qos_tier_participants', 'Local participants by last reported QoS tier', ['tier']),
    gRecordings: m.gauge('recordings_active', 'Rooms with an active recording (this instance)'),
  };
}

module.exports = { createMetrics, createAppMetrics };
