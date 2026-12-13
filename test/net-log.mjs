// Loaded into a Bridge process by a test: writes down every host the process opens a connection to.
import net from 'net'; import fs from 'fs'
const out = process.env.LL_NETLOG, orig = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...a) { try { let o = Array.isArray(a[0]) ? a[0][0] : a[0]; if (typeof o !== 'object' || !o) o = { port: a[0], host: a[1] }; if (out && o && !o.path) fs.appendFileSync(out, (o.host || o.hostname || o.servername || 'localhost') + ':' + o.port + '\n') } catch {} return orig.apply(this, a) }
