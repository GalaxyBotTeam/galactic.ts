import { ClusterCalculator } from "./ClusterCalculator";
import { ClusterReclusterer } from "./ClusterReclusterer";
import { BridgeInstanceConnection } from "./BridgeInstanceConnection";
import { BridgeClusterConnectionStatus } from "../domain/BridgeClusterState";
import { TypedEmitter } from "../general/TypedEmitter";
import type { BridgeEvents } from "./Bridge";
import { IdentifyGate } from "./IdentifyGate";

export const DRAIN_POLL_INTERVAL_MS = 1000;
/** How long closing the connection of a stopped instance may take before its socket is destroyed. */
export const CLOSE_TIMEOUT_MS = 5000;

/**
 * Closes the connection, destroying it if the graceful close does not finish in time. net-ipc's close()
 * waits for every write still queued for backpressure, which can be forever (PLN-711).
 */
export async function closeWithin(connection: BridgeInstanceConnection['connection'], reason: string, allowReconnect: boolean, timeoutMs = CLOSE_TIMEOUT_MS): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const closed = await Promise.race([
        connection.close(reason, allowReconnect).then(() => true, () => true),
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
    clearTimeout(timer);
    if (!closed) connection.destroy(reason);
}

/** Ack-handshake + drain-wait poll for stopping one instance - was Bridge.stopInstance. */
export class InstanceStopCoordinator {
    constructor(
        private readonly calculator: ClusterCalculator,
        private readonly reclusterer: ClusterReclusterer,
        private readonly connectedInstances: Map<string, BridgeInstanceConnection>,
        private readonly events: TypedEmitter<BridgeEvents>,
        private readonly gate: IdentifyGate,
    ) {}

    async stop(connection: BridgeInstanceConnection, recluster = true, drainTimeoutMs?: number): Promise<void> {
        connection.markPendingStop();

        await connection.eventManager.send({ type: 'INSTANCE_STOP_ACK' });
        this.events.emit('INSTANCE_STOP_ACK', connection);

        if (recluster && this.connectedInstances.size > 1) {
            await this.drainViaRecluster(connection, drainTimeoutMs);
        } else {
            await this.stopImmediately(connection);
        }
    }

    private async drainViaRecluster(connection: BridgeInstanceConnection, drainTimeoutMs?: number): Promise<void> {
        let clusterToSteal;
        while ((clusterToSteal = this.calculator.getClusterForConnection(connection).filter(c =>
            c.connectionStatus === BridgeClusterConnectionStatus.CONNECTED ||
            c.connectionStatus === BridgeClusterConnectionStatus.STARTING ||
            c.connectionStatus === BridgeClusterConnectionStatus.RECLUSTERING)[0]) !== undefined) {
            if (clusterToSteal.connectionStatus !== BridgeClusterConnectionStatus.CONNECTED) break;

            const least = this.calculator.getClusterWithLowestLoad(this.connectedInstances);
            if (!least) {
                this.events.emit('ERROR', 'Reclustering failed: No least cluster found.');
                await connection.eventManager.send({ type: 'CLUSTER_STOP', data: { id: clusterToSteal.clusterID } });
                clusterToSteal.markDisconnected();
                continue;
            }

            await this.gate.acquire(clusterToSteal.shardList);
            if (clusterToSteal.connectionStatus !== BridgeClusterConnectionStatus.CONNECTED) continue;
            this.reclusterer.steal(clusterToSteal, least);
        }

        await this.waitForDrain(connection, drainTimeoutMs);

        await connection.eventManager.send({ type: 'INSTANCE_STOP' });
        this.events.emit('INSTANCE_STOP', connection);

        this.connectedInstances.delete(connection.connection.id);
        await closeWithin(connection.connection, 'Instance stopped.', false);
    }

    /** Resolves once no cluster still has `connection` as its old connection; rejects after `timeoutMs` if given. */
    waitForDrain(connection: BridgeInstanceConnection, timeoutMs?: number): Promise<void> {
        return new Promise((resolve, reject) => {
            const timeout = timeoutMs === undefined ? undefined : setTimeout(() => {
                clearInterval(interval);
                reject(new Error(`Instance ${connection.instanceID} did not drain within ${timeoutMs}ms`));
            }, timeoutMs);
            const interval = setInterval(() => {
                const stillDraining = this.calculator.getOldClusterForConnection(connection)[0];
                if (!stillDraining) {
                    clearInterval(interval);
                    clearTimeout(timeout);
                    resolve();
                }
            }, DRAIN_POLL_INTERVAL_MS);
        });
    }

    private async stopImmediately(connection: BridgeInstanceConnection): Promise<void> {
        this.calculator.getClusterForConnection(connection).forEach(cluster => {
            cluster.markDisconnected();
            this.events.emit('CLUSTER_STOPPED', cluster);
        });

        await connection.eventManager.send({ type: 'INSTANCE_STOP' });
        this.events.emit('INSTANCE_STOP', connection);

        this.connectedInstances.delete(connection.connection.id);
        await closeWithin(connection.connection, 'Instance stopped.', true);
    }
}
