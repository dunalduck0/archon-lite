import assert from 'node:assert/strict';
import { connect, createServer, type Socket } from 'node:net';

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
    let buffered = Buffer.alloc(0);
    let withhold = false;
    back.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 5) {
        const length = 1 + buffered.readUInt32BE(1);
        assert.ok(length >= 5 && length <= 16 * 1024 * 1024);
        if (buffered.length < length) return;
        const frame = buffered.subarray(0, length);
        buffered = buffered.subarray(length);
        const kind = frame[0];
        if (kind === 67 && frame.toString('ascii', 5, frame.length - 1) === armed) withhold = true; // CommandComplete
        if (!withhold) front.write(frame);
        if (withhold && kind === 90) { // ReadyForQuery
          armed = undefined;
          drops++;
          front.destroy();
          back.destroy();
          return;
        }
      }
    });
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
