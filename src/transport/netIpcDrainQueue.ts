import type { Socket } from "net";

/** A write that hit backpressure; net-ipc settles it on the socket's `drain`. */
type PendingWrite = Promise<void> & { resolve(): void; reject(error: Error): void };

/** The net-ipc internals this works on: a server-side `Connection` or a `Client`. */
type NetIpcEndpoint = { connection: Socket | null; _drainQueue: PendingWrite[] };

/** Endpoints and sockets already handled, so a second call (e.g. a repeated READY) adds no listeners. */
const owned = new WeakSet<object>();

/**
 * net-ipc 2.2.2 puts `_drainQueue` on the prototype, so every Connection and Client of a process shares
 * one queue, and `_drain()` settles only half of it per `drain`. A write that hits backpressure on a
 * connection that then dies stays pending forever, and `close()` of any other connection awaits the
 * whole queue (`Promise.allSettled(this._drainQueue)`) - it never returns. On a Bridge that ran for days
 * that hung the rolling reload (PLN-711).
 *
 * This gives the endpoint its own queue, settles all of it on `drain`, and rejects what is left once its
 * socket closes. Call it whenever the endpoint has a new socket (a Client gets one per connect).
 */
export function ownDrainQueue(endpoint: unknown): void {
    const target = endpoint as NetIpcEndpoint;
    if (!owned.has(target)) {
        owned.add(target);
        target._drainQueue = [];
    }

    const socket = target.connection;
    if (!socket || owned.has(socket)) return;
    owned.add(socket);

    const queue = target._drainQueue;
    socket.on('drain', () => {
        // net-ipc's own listener ran first and settled half; this settles the rest.
        while (queue.length > 0) queue.shift()!.resolve();
    });
    socket.on('close', () => {
        // Nothing drains a closed socket; whatever waits on it would wait forever.
        while (queue.length > 0) queue.shift()!.reject(new Error('Connection closed before the write was flushed'));
    });
}
