import net from 'node:net';

const OP = {
  CREATE: 1,
  DELETE: 2,
  EXISTS: 3,
  GETDATA: 4,
  SETDATA: 5,
  GETACL: 6,
  SETACL: 7,
  GETCHILDREN: 8,
  SYNC: 9,
  PING: 11,
  GETCHILDREN2: 12,
  CREATE2: 15,
  AUTH: 100,
  CLOSE: -11,
};

const ERR = {
  OK: 0,
  NONODE: -101,
  BADVERSION: -103,
  NODEEXISTS: -110,
  NOTEMPTY: -111,
};

function i32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeInt32BE(value);
  return buffer;
}

function i64(value) {
  const buffer = Buffer.alloc(8);
  buffer.writeBigInt64BE(BigInt(value));
  return buffer;
}

function string(value) {
  const data = Buffer.from(value, 'utf8');
  return Buffer.concat([i32(data.length), data]);
}

function buffer(value) {
  if (value === null || value === undefined) return i32(-1);
  return Buffer.concat([i32(value.length), value]);
}

function encodeStat(node) {
  return Buffer.concat([
    i64(node?.czxid ?? 0),
    i64(node?.mzxid ?? 0),
    i64(node?.ctime ?? 0),
    i64(node?.mtime ?? 0),
    i32(node?.version ?? 0),
    i32(node?.cversion ?? 0),
    i32(node?.aversion ?? 0),
    i64(node?.ephemeralOwner ?? 0),
    i32(node?.data ? node.data.length : 0),
    i32(node?.children?.size ?? 0),
    i64(node?.pzxid ?? 0),
  ]);
}

function replyHeader(xid, err = 0, zxid = 1) {
  return Buffer.concat([i32(xid), i64(zxid), i32(err)]);
}

function frame(payload) {
  return Buffer.concat([i32(payload.length), payload]);
}

function reply(xid, err = 0, body = Buffer.alloc(0)) {
  return frame(Buffer.concat([replyHeader(xid, err), body]));
}

function encodeAclVector(acl) {
  return Buffer.concat([
    i32(acl.length),
    ...acl.flatMap((entry) => [i32(entry.perms), string(entry.scheme), string(entry.auth)]),
  ]);
}

class Reader {
  constructor(buffer) {
    this.buffer = buffer;
    this.offset = 0;
  }

  int32() {
    const value = this.buffer.readInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  int64() {
    const value = this.buffer.readBigInt64BE(this.offset);
    this.offset += 8;
    return value;
  }

  bool() {
    const value = this.buffer[this.offset] !== 0;
    this.offset += 1;
    return value;
  }

  bytes() {
    const length = this.int32();
    if (length < 0) return null;
    const value = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  string() {
    const value = this.bytes();
    return value === null ? null : value.toString('utf8');
  }

  acl() {
    const count = this.int32();
    const entries = [];
    for (let index = 0; index < count; index += 1) {
      const perms = this.int32();
      const scheme = this.string();
      const auth = this.string();
      entries.push({ perms, scheme, auth });
    }
    return entries;
  }
}

export class MockZooKeeperServer {
  constructor() {
    this.sessionTimeout = 10000;
    this.sessionId = 0x1122334455667788n;
    this.password = Buffer.alloc(16, 0x5a);
    this.nodes = new Map();
    this.sockets = new Set();
    this.nodes.set('/', {
      data: Buffer.alloc(0),
      version: 0,
      cversion: 0,
      aversion: 0,
      children: new Set(),
      acl: [{ perms: 31, scheme: 'world', auth: 'anyone' }],
    });
    this.server = net.createServer((socket) => this.handleSocket(socket));
  }

  listen() {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve(this.server.address().port));
    });
  }

  close() {
    for (const socket of this.sockets) socket.destroy();
    return new Promise((resolve) => this.server.close(resolve));
  }

  notify(type, state, path) {
    const payload = Buffer.concat([replyHeader(-1, 0, 0), i32(type), i32(state), string(path)]);
    const encoded = frame(payload);
    for (const socket of this.sockets) {
      if (!socket.destroyed) socket.write(encoded);
    }
  }

  handleSocket(socket) {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    let pending = Buffer.alloc(0);
    let handshaken = false;
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4) {
        const length = pending.readInt32BE(0);
        if (pending.length < 4 + length) break;
        const payload = pending.subarray(4, 4 + length);
        pending = pending.subarray(4 + length);
        if (!handshaken) {
          this.sendHandshake(socket, payload);
          handshaken = true;
          continue;
        }
        const reader = new Reader(payload);
        const xid = reader.int32();
        const type = reader.int32();
        this.process(socket, xid, type, reader);
      }
    });
  }

  sendHandshake(socket, payload) {
    const request = new Reader(payload);
    const protocolVersion = request.int32();
    request.int64();
    this.sessionTimeout = request.int32();
    request.int64();
    request.bytes();
    if (protocolVersion !== 0 || payload.length !== 45) {
      socket.destroy();
      return;
    }
    const response = Buffer.alloc(37);
    let offset = 0;
    response.writeInt32BE(0, offset);
    offset += 4;
    response.writeInt32BE(this.sessionTimeout, offset);
    offset += 4;
    response.writeBigInt64BE(this.sessionId, offset);
    offset += 8;
    response.writeInt32BE(this.password.length, offset);
    offset += 4;
    this.password.copy(response, offset);
    offset += this.password.length;
    response.writeInt8(0, offset);
    socket.write(frame(response));
  }

  process(socket, xid, type, reader) {
    switch (type) {
      case OP.CREATE:
      case OP.CREATE2: {
        const path = reader.string();
        const data = reader.bytes() ?? Buffer.alloc(0);
        const acl = reader.acl();
        const flags = reader.int32();
        if (this.nodes.has(path)) {
          socket.write(reply(xid, ERR.NODEEXISTS));
          return;
        }
        const parentPath = path.slice(0, path.lastIndexOf('/')) || '/';
        const parent = this.nodes.get(parentPath);
        if (!parent) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        const node = {
          data: Buffer.from(data),
          version: 0,
          cversion: 0,
          aversion: 0,
          children: new Set(),
          acl,
          flags,
        };
        this.nodes.set(path, node);
        parent.children.add(path.slice(path.lastIndexOf('/') + 1));
        parent.cversion += 1;
        const body = type === OP.CREATE2 ? Buffer.concat([string(path), encodeStat(node)]) : string(path);
        socket.write(reply(xid, ERR.OK, body));
        return;
      }
      case OP.EXISTS: {
        const path = reader.string();
        reader.bool();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        socket.write(reply(xid, ERR.OK, encodeStat(node)));
        return;
      }
      case OP.GETDATA: {
        const path = reader.string();
        reader.bool();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        socket.write(reply(xid, ERR.OK, Buffer.concat([buffer(node.data), encodeStat(node)])));
        return;
      }
      case OP.SETDATA: {
        const path = reader.string();
        const data = reader.bytes() ?? Buffer.alloc(0);
        const version = reader.int32();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        if (version !== -1 && version !== node.version) {
          socket.write(reply(xid, ERR.BADVERSION));
          return;
        }
        node.data = Buffer.from(data);
        node.version += 1;
        socket.write(reply(xid, ERR.OK, encodeStat(node)));
        return;
      }
      case OP.DELETE: {
        const path = reader.string();
        const version = reader.int32();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        if (version !== -1 && version !== node.version) {
          socket.write(reply(xid, ERR.BADVERSION));
          return;
        }
        if (node.children.size > 0) {
          socket.write(reply(xid, ERR.NOTEMPTY));
          return;
        }
        this.nodes.delete(path);
        const parentPath = path.slice(0, path.lastIndexOf('/')) || '/';
        const parent = this.nodes.get(parentPath);
        if (parent) parent.children.delete(path.slice(path.lastIndexOf('/') + 1));
        socket.write(reply(xid, ERR.OK));
        return;
      }
      case OP.GETCHILDREN:
      case OP.GETCHILDREN2: {
        const path = reader.string();
        reader.bool();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        const children = [...node.children];
        const vector = Buffer.concat([i32(children.length), ...children.map(string)]);
        const body = type === OP.GETCHILDREN2 ? Buffer.concat([vector, encodeStat(node)]) : vector;
        socket.write(reply(xid, ERR.OK, body));
        return;
      }
      case OP.GETACL: {
        const path = reader.string();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        socket.write(reply(xid, ERR.OK, Buffer.concat([encodeAclVector(node.acl), encodeStat(node)])));
        return;
      }
      case OP.SETACL: {
        const path = reader.string();
        const acl = reader.acl();
        const version = reader.int32();
        const node = this.nodes.get(path);
        if (!node) {
          socket.write(reply(xid, ERR.NONODE));
          return;
        }
        if (version !== -1 && version !== node.aversion) {
          socket.write(reply(xid, ERR.BADVERSION));
          return;
        }
        node.acl = acl;
        node.aversion += 1;
        socket.write(reply(xid, ERR.OK, encodeStat(node)));
        return;
      }
      case OP.AUTH: {
        reader.int32();
        reader.string();
        reader.string();
        socket.write(reply(xid, ERR.OK));
        return;
      }
      case OP.PING:
        socket.write(reply(xid, ERR.OK));
        return;
      case OP.CLOSE:
        return;
      default:
        socket.write(reply(xid, -6));
    }
  }
}
