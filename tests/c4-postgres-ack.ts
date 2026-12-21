import assert from 'node:assert/strict';
import { connect, createServer, type Socket } from 'node:net';
import pg from 'pg';

// Never give the client CommandComplete or ReadyForQuery for the armed write.
export function postgresAckFilter(armed: (tag: string) => boolean, receiver: (frame: Buffer) => void, drop: () => void) {
  let buffered = Buffer.alloc(0);
  let withhold = false;
  return (chunk: Buffer) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 5) {
      const length = 1 + buffered.readUInt32BE(1);
      assert.ok(length >= 5 && length <= 16 * 1024 * 1024);
      if (buffered.length < length) return;
      const frame = buffered.subarray(0, length);
      buffered = buffered.subarray(length);
      const kind = frame[0];
      if (kind === 67 && armed(frame.toString('ascii', 5, frame.length - 1))) withhold = true; // CommandComplete
      if (!withhold) receiver(frame);
      if (withhold && kind === 90) { // ReadyForQuery
        drop();
        return;
      }
    }
  };
}

// Attach a test-only filter to the next connection; no extra listener or port.
export async function withWriterAckFault<T>(open: () => Promise<T>,
  options?: { after?: 'INSERT 0 1' | 'UPDATE 1'; prepare?: (client: pg.Client) => Promise<void> }) {
  const descriptor = Object.getOwnPropertyDescriptor(pg.Client.prototype, 'connect');
  const connect = pg.Client.prototype.connect;
  let armed = false;
  let writeSeen = false;
  let dropped = false;
  assert.ok(descriptor);
  Object.defineProperty(pg.Client.prototype, 'connect', {
    ...descriptor,
    value(this: pg.Client, ...args: unknown[]) {
      const socket = this.connection.stream;
      const emit = socket.emit.bind(socket);
      const filter = postgresAckFilter(tag => {
        if (armed && tag === options?.after) writeSeen = true;
        return armed && writeSeen && tag === 'COMMIT';
      }, frame => emit('data', frame), () => {
        armed = false;
        dropped = true;
        socket.destroy();
      });
      socket.emit = (event: string | symbol, ...values: unknown[]) => {
        if (event !== 'data' || !Buffer.isBuffer(values[0])) return emit(event, ...values);
        filter(values[0]);
        return true;
      };
      const connected = Reflect.apply(connect, this, args);
      return options?.prepare ? Promise.resolve(connected).then(async value => {
        await options.prepare?.(this);
        return value;
      }) : connected;
    },
  });
  try {
    const value = await open();
    return { value, arm() { writeSeen = !options?.after; armed = true; }, dropped: () => dropped };
  } finally {
    Object.defineProperty(pg.Client.prototype, 'connect', descriptor);
  }
}

// Forward only the disposable database on loopback. Drop a real successful
// response after PostgreSQL reaches ReadyForQuery, without simulating commits.
export async function postgresAckFault(target: number, port = 4436) {
  let armed: string | undefined;
  let drops = 0;
  const sockets = new Set<Socket>();
  const server = createServer(front => {
    const back = connect(target, '127.0.0.1');
    for (const socket of [front, back]) {
      sockets.add(socket);
      socket.once('error', () => socket.destroy());
      socket.once('close', () => {
        sockets.delete(socket);
        (socket === front ? back : front).destroy();
      });
    }
    front.pipe(back);
    back.on('data', postgresAckFilter(tag => tag === armed, frame => front.write(frame), () => {
      armed = undefined;
      drops++;
      front.destroy();
      back.destroy();
    }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    port,
    arm(tag: 'COMMIT' | 'UPDATE 1') { assert.equal(armed, undefined); armed = tag; },
    drops: () => drops,
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
    }),
  };
}
