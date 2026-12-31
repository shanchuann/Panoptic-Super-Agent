/** Reject accidental provider egress from Node during local builds and loopback checks. */
const net = require('node:net')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = first && typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : undefined
  if (host && !['127.0.0.1', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1'].includes(String(host).toLowerCase())) {
    throw Object.assign(new Error('Offline M5 preparation permits loopback only'), { code: 'ENETUNREACH' })
  }
  return connect.apply(this, args)
}
