import { afterEach, describe, expect, it } from 'vitest';
import { Client, Server, type Connection } from 'net-ipc';
import { ownDrainQueue } from '../../../src/transport/netIpcDrainQueue';

const PORT = 45_000 + Math.floor(Math.random() * 1000);
const BIG = 'x'.repeat(1024 * 1024);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const within = <T>(promise: Promise<T>, ms: number) =>
    Promise.race([promise.then(() => 'settled' as const), sleep(ms).then(() => 'pending' as const)]);

type Queued = { _drainQueue: unknown[] };

/** A server whose connections get their own queue, as BridgeServer does, unless `fix` is false. */
async function serve(fix: boolean) {
    const server = new Server({ port: PORT });
    const connections: Connection[] = [];
    server.on('connect', (connection) => {
        if (fix) ownDrainQueue(connection);
        connections.push(connection);
    });
    await server.start();
    // server.close() would wait on the same queues this is about; tear down hard instead.
    cleanup = () => {
        for (const connection of connections) connection.destroy();
        (server as unknown as { server: { close(): void } }).server.close();
        // The unfixed run leaves its stuck write in the queue all net-ipc objects share; drop it.
        (Object.getPrototypeOf(connections[0] ?? {}) as Partial<Queued>)._drainQueue?.splice(0);
    };
    return { server, connections };
}

async function connect() {
    const client = new Client({ host: '127.0.0.1', port: PORT });
    await client.connect();
    await sleep(100);
    return client;
}

/** Fills the socket of a client that stopped reading until a write is left waiting for `drain`. */
function backpressure(connection: Connection) {
    for (let i = 0; i < 64 && (connection as unknown as Queued)._drainQueue.length === 0; i++) {
        connection.send({ big: BIG }).catch(() => {});
    }
}

/** A connection hits backpressure and dies; afterwards a healthy one is closed. */
async function closeAfterDeadConnection(fix: boolean) {
    const { server, connections } = await serve(fix);

    const dying = await connect();
    dying.connection!.pause();
    backpressure(connections[0]);
    expect((connections[0] as unknown as Queued)._drainQueue.length).toBeGreaterThan(0);
    dying.connection!.destroy();
    await sleep(200);

    await connect();
    return within(connections.at(-1)!.close('Instance stopped.', false), 2000);
}

let cleanup: (() => unknown) | undefined;

describe('ownDrainQueue', () => {
    afterEach(async () => {
        await cleanup?.();
        cleanup = undefined;
    });

    // Documents the net-ipc 2.2.2 bug the helper works around; if this starts failing, net-ipc was fixed.
    it('without it, close() of a healthy connection hangs on a write of a dead one', async () => {
        expect(await closeAfterDeadConnection(false)).toBe('pending');
    });

    // PLN-711: the rolling reload hung in exactly this close().
    it('with it, close() of a healthy connection returns', async () => {
        expect(await closeAfterDeadConnection(true)).toBe('settled');
    });

    it('settles every write waiting for drain, not only half', async () => {
        const { server, connections } = await serve(true);
        const client = await connect();
        client.connection!.pause();

        const writes = Array.from({ length: 8 }, () => connections[0].send({ big: BIG }));
        client.connection!.resume();

        expect(await within(Promise.all(writes), 5000)).toBe('settled');
    });

    it('rejects writes still waiting when the socket closes', async () => {
        const { server, connections } = await serve(true);
        const client = await connect();
        client.connection!.pause();
        backpressure(connections[0]);
        const waiting = (connections[0] as unknown as Queued)._drainQueue[0] as Promise<void>;
        const outcome = waiting.then(() => 'resolved', () => 'rejected');

        client.connection!.destroy();

        expect(await Promise.race([outcome, sleep(2000).then(() => 'pending')])).toBe('rejected');
    });
});
