'use strict';
const os = require('os');

/** Discover the physical Wi-Fi / Ethernet LAN IPv4 (dev only; used for phone pairing over LAN). */
function getLocalNetworkIp() {
  const interfaces = os.networkInterfaces();
  const skipName = /virtual|vbox|vmware|host-only|bluetooth|loopback|docker|veth|br-/i;
  const ok = (n) => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.') && !n.address.startsWith('192.168.56.');
  for (const name of Object.keys(interfaces)) {
    if (skipName.test(name)) continue;
    for (const n of interfaces[name] || []) if (ok(n)) return n.address;
  }
  for (const name of Object.keys(interfaces)) {
    for (const n of interfaces[name] || []) if (ok(n)) return n.address;
  }
  return 'localhost';
}

module.exports = { getLocalNetworkIp };
