import net from 'node:net';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

function message(type, payload) {
  const buffer = Buffer.alloc(5 + payload.length);
  buffer[0] = type.charCodeAt(0);
  buffer.writeInt32BE(4 + payload.length, 1);
  payload.copy(buffer, 5);
  return buffer;
}

const cstring = (value) => Buffer.from(`${value}\0`, 'utf8');
const authOk = () => {
  const payload = Buffer.alloc(4);
  payload.writeInt32BE(0);
  return message('R', payload);
};
const parameterStatus = (name, value) => message('S', Buffer.concat([cstring(name), cstring(value)]));
const backendKey = () => {
  const payload = Buffer.alloc(8);
  payload.writeInt32BE(1234, 0);
  payload.writeInt32BE(5678, 4);
  return message('K', payload);
};
const ready = (status = 'I') => message('Z', Buffer.from(status));
const parseComplete = () => message('1', Buffer.alloc(0));
const bindComplete = () => message('2', Buffer.alloc(0));
const closeComplete = () => message('3', Buffer.alloc(0));
const noData = () => message('n', Buffer.alloc(0));
const commandComplete = (tag) => message('C', cstring(tag));

function rowDescription(fields) {
  const parts = [Buffer.alloc(2)];
  parts[0].writeInt16BE(fields.length, 0);
  for (const field of fields) {
    const details = Buffer.alloc(18);
    details.writeInt32BE(0, 0);
    details.writeInt16BE(0, 4);
    details.writeInt32BE(field.oid ?? 25, 6);
    details.writeInt16BE(-1, 10);
    details.writeInt32BE(-1, 12);
    details.writeInt16BE(0, 16);
    parts.push(cstring(field.name), details);
  }
  return message('T', Buffer.concat(parts));
}

function dataRow(values) {
  const parts = [Buffer.alloc(2)];
  parts[0].writeInt16BE(values.length, 0);
  for (const value of values) {
    if (value === null) {
      const length = Buffer.alloc(4);
      length.writeInt32BE(-1, 0);
      parts.push(length);
    } else {
      const valueBuffer = Buffer.from(String(value), 'utf8');
      const length = Buffer.alloc(4);
      length.writeInt32BE(valueBuffer.length, 0);
      parts.push(length, valueBuffer);
    }
  }
  return message('D', Buffer.concat(parts));
}

function parameterDescription(oids) {
  const payload = Buffer.alloc(2 + 4 * oids.length);
  payload.writeInt16BE(oids.length, 0);
  oids.forEach((oid, index) => payload.writeInt32BE(oid, 2 + 4 * index));
  return message('t', payload);
}

function errorResponse(fields) {
  const parts = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`${key}${value}\0`, 'utf8'));
  }
  parts.push(Buffer.from('\0', 'utf8'));
  return message('E', Buffer.concat(parts));
}

const queries = new Map([
  [
    "SELECT 1 AS one, 'hello' AS greeting",
    {
      fields: [{ name: 'one', oid: 23 }, { name: 'greeting', oid: 25 }],
      rows: [['1', 'hello']],
      tag: 'SELECT 1',
    },
  ],
  [
    'SELECT $1::text AS name',
    { fields: [{ name: 'name', oid: 25 }], rows: null, tag: 'SELECT 1', paramOids: [25] },
  ],
  [
    'SELECT $1::int AS age',
    { fields: [{ name: 'age', oid: 23 }], rows: null, tag: 'SELECT 1', paramOids: [23] },
  ],
  [
    'SELECT $1::text AS value',
    { fields: [{ name: 'value', oid: 25 }], rows: null, tag: 'SELECT 1', paramOids: [25] },
  ],
]);

function describeQuery(text) {
  const trimmed = text.trim();
  if (queries.has(text)) return queries.get(text);
  if (/^INSERT\b/i.test(trimmed)) return { fields: [], rows: null, tag: 'INSERT 0 1' };
  if (/^BEGIN\b/i.test(trimmed)) return { fields: [], rows: null, tag: 'BEGIN' };
  if (/^ROLLBACK\b/i.test(trimmed)) return { fields: [], rows: null, tag: 'ROLLBACK' };
  if (/^SELECT\b/i.test(trimmed)) {
    return { fields: [{ name: '?column?', oid: 25 }], rows: [['1']], tag: 'SELECT 1' };
  }
  return { fields: [], rows: null, tag: 'OK' };
}

function isMissingRelationError(text) {
  return /nonexistent_table_xyz/i.test(text);
}

function createConnection(socket) {
  let buffer = Buffer.alloc(0);
  let startupDone = false;
  let transactionStatus = 'I';
  const prepared = new Map();
  const portals = new Map();

  function sendReady() {
    socket.write(ready(transactionStatus));
  }

  function sendQueryResult(query, rows) {
    const output = [];
    if (query.fields.length > 0) output.push(rowDescription(query.fields));
    for (const row of rows ?? []) output.push(dataRow(row));
    output.push(commandComplete(query.tag));
    output.push(ready(transactionStatus));
    socket.write(Buffer.concat(output));
  }

  function handleSimpleQuery(text) {
    const trimmed = text.trim();
    if (/^BEGIN\b/i.test(trimmed)) {
      transactionStatus = 'T';
      socket.write(Buffer.concat([commandComplete('BEGIN'), ready(transactionStatus)]));
      return;
    }
    if (/^ROLLBACK\b/i.test(trimmed)) {
      transactionStatus = 'I';
      socket.write(Buffer.concat([commandComplete('ROLLBACK'), ready(transactionStatus)]));
      return;
    }
    if (isMissingRelationError(trimmed)) {
      if (transactionStatus === 'T') transactionStatus = 'E';
      socket.write(
        Buffer.concat([
          errorResponse({
            S: 'ERROR',
            V: 'ERROR',
            C: '42P01',
            M: 'relation "nonexistent_table_xyz" does not exist',
            F: 'parse_relation.c',
            L: '1234',
            R: 'parserOpenTable',
          }),
          ready(transactionStatus),
        ]),
      );
      return;
    }
    const query = describeQuery(text);
    if (query.fields.length > 0) {
      sendQueryResult(query, query.rows);
    } else {
      socket.write(Buffer.concat([commandComplete(query.tag), ready(transactionStatus)]));
    }
  }

  function handleMessage(type, payload) {
    if (type === 'Q') {
      handleSimpleQuery(payload.toString('utf8').replace(/\0$/, ''));
      return;
    }
    if (type === 'P') {
      const nameEnd = payload.indexOf(0);
      const name = payload.subarray(0, nameEnd).toString();
      const queryEnd = payload.indexOf(0, nameEnd + 1);
      const queryText = payload.subarray(nameEnd + 1, queryEnd).toString();
      const parameterCount = payload.readInt16BE(queryEnd + 1);
      const paramOids = [];
      let offset = queryEnd + 3;
      for (let index = 0; index < parameterCount; index += 1) {
        paramOids.push(payload.readInt32BE(offset));
        offset += 4;
      }
      prepared.set(name, { queryText, paramOids });
      socket.write(parseComplete());
      return;
    }
    if (type === 'B') {
      let offset = 0;
      let end = payload.indexOf(0, offset);
      const portal = payload.subarray(offset, end).toString();
      offset = end + 1;
      end = payload.indexOf(0, offset);
      const statement = payload.subarray(offset, end).toString();
      offset = end + 1;
      const formatCount = payload.readInt16BE(offset);
      offset += 2 + 2 * formatCount;
      const parameterCount = payload.readInt16BE(offset);
      offset += 2;
      const params = [];
      for (let index = 0; index < parameterCount; index += 1) {
        const length = payload.readInt32BE(offset);
        offset += 4;
        if (length < 0) {
          params.push(null);
        } else {
          params.push(payload.subarray(offset, offset + length).toString('utf8'));
          offset += length;
        }
      }
      const resultFormatCount = payload.readInt16BE(offset);
      offset += 2 + 2 * resultFormatCount;
      portals.set(portal, { statement, params });
      socket.write(bindComplete());
      return;
    }
    if (type === 'D') {
      const kind = String.fromCharCode(payload[0]);
      const name = payload.subarray(1).toString().replace(/\0$/, '');
      if (kind === 'S') {
        const statement = prepared.get(name);
        const query = describeQuery(statement.queryText);
        const placeholders = [...statement.queryText.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
        const count = Math.max(placeholders.length ? Math.max(...placeholders) : 0, statement.paramOids.length);
        const oids = Array.from(
          { length: count },
          (_, index) => statement.paramOids[index] ?? query.paramOids?.[index] ?? 25,
        );
        const parts = [parameterDescription(oids)];
        parts.push(query.fields.length > 0 ? rowDescription(query.fields) : noData());
        socket.write(Buffer.concat(parts));
      } else {
        const portal = portals.get(name);
        const statement = prepared.get(portal?.statement ?? '');
        const query = describeQuery(statement?.queryText ?? '');
        socket.write(query.fields.length > 0 ? rowDescription(query.fields) : noData());
      }
      return;
    }
    if (type === 'E') {
      const end = payload.indexOf(0);
      const portalName = payload.subarray(0, end).toString();
      const portal = portals.get(portalName);
      const statement = prepared.get(portal?.statement ?? '');
      const query = describeQuery(statement.queryText);
      let rows = query.rows;
      if (rows === null) {
        if (portal.params[0] === null) {
          rows = [[null]];
        } else if (statement.queryText === 'SELECT $1::text AS name' || statement.queryText === 'SELECT $1::text AS value') {
          rows = [[portal.params[0] ?? '']];
        } else if (statement.queryText === 'SELECT $1::int AS age') {
          rows = [[portal.params[0] ?? '0']];
        } else {
          rows = [['1']];
        }
      }
      const output = rows.map(dataRow);
      output.push(commandComplete(query.tag));
      socket.write(Buffer.concat(output));
      return;
    }
    if (type === 'S') {
      sendReady();
      return;
    }
    if (type === 'C') {
      socket.write(closeComplete());
      return;
    }
    if (type === 'X') {
      socket.end();
    }
  }

  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (!startupDone) {
        if (buffer.length < 4) break;
        const length = buffer.readInt32BE(0);
        if (length < 4 || buffer.length < length) break;
        const packet = buffer.subarray(0, length);
        buffer = buffer.subarray(length);
        const code = packet.readInt32BE(4);
        if (length === 8 && (code === 80877103 || code === 80877104)) {
          socket.write(Buffer.from('N'));
          continue;
        }
        startupDone = true;
        socket.write(
          Buffer.concat([
            authOk(),
            parameterStatus('server_version', '18.0'),
            parameterStatus('server_encoding', 'UTF8'),
            parameterStatus('client_encoding', 'UTF8'),
            backendKey(),
            ready(transactionStatus),
          ]),
        );
        continue;
      }
      if (buffer.length < 5) break;
      const type = String.fromCharCode(buffer[0]);
      const length = buffer.readInt32BE(1);
      if (length < 4 || buffer.length < 1 + length) break;
      const packet = buffer.subarray(0, 1 + length);
      buffer = buffer.subarray(1 + length);
      handleMessage(type, packet.subarray(5));
    }
  });
}

const server = net.createServer(createConnection);
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`PORT ${server.address().port}\n`);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on('SIGTERM', () => process.exit(0));
}
