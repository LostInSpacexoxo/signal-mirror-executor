import assert from 'node:assert/strict';
import { Socket } from 'node:net';
// Guard the whole process, including any unexpected SDK background requests.
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  assert.equal(options.host, '127.0.0.1', 'Non-loopback connection blocked');
  return connect.apply(this, args);
};
process.env.NO_PROXY = '127.0.0.1';
