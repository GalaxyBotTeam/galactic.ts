import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { ChildProcessLifecycle } from '../../../src/instance/ChildProcessLifecycle';
import { ClusterProcess } from '../../../src/cluster/ClusterProcess';
import { TypedEmitter } from '../../../src/general/TypedEmitter';
import type { BotInstanceEvents } from '../../../src/instance/BotInstance';

function fakeChild() {
    const child = new EventEmitter() as EventEmitter & { pid: number; exitCode: number | null; kill: ReturnType<typeof vi.fn> };
    child.pid = 4242;
    child.exitCode = null;
    child.kill = vi.fn(() => true);
    return child;
}

function setup(selfDestruct: () => Promise<unknown>) {
    const events = new TypedEmitter<BotInstanceEvents>();
    const killed = vi.fn();
    events.on('PROCESS_KILLED', killed);
    const child = fakeChild();
    const cp = {
        id: 3,
        child,
        markStopped: vi.fn(),
        eventManager: { request: vi.fn(selfDestruct) },
    } as unknown as ClusterProcess;
    return { lifecycle: new ChildProcessLifecycle(events), cp, child, killed };
}

describe('ChildProcessLifecycle.kill', () => {
    it('emits PROCESS_KILLED once the process exits after a clean self-destruct', async () => {
        // A cluster that moves to another instance answers SELF_DESTRUCT and exits on its own.
        // Listeners (the bot's manager stops its per-cluster cron jobs here) must still hear about it.
        const { lifecycle, cp, child, killed } = setup(async () => undefined);

        const done = lifecycle.kill(cp, 'Request to stop cluster 3');
        await Promise.resolve();
        await Promise.resolve();
        expect(killed).not.toHaveBeenCalled();

        child.exitCode = 0;
        child.emit('exit', 0, null);
        await done;

        expect(child.kill).not.toHaveBeenCalled();
        expect(killed).toHaveBeenCalledTimes(1);
        expect(killed).toHaveBeenCalledWith(cp, 'Request to stop cluster 3', false);
    });

    it('emits PROCESS_KILLED exactly once when the cluster does not answer and is SIGKILLed', async () => {
        const { lifecycle, cp, child, killed } = setup(async () => { throw new Error('timeout'); });
        vi.spyOn(process, 'kill').mockImplementation(() => true);

        const done = lifecycle.kill(cp, 'Cluster took too long to start');
        await vi.waitFor(() => expect(child.kill).toHaveBeenCalledWith('SIGKILL'));
        child.exitCode = 137;
        child.emit('exit', null, 'SIGKILL');
        await done;

        expect(killed).toHaveBeenCalledTimes(1);
        expect(killed).toHaveBeenCalledWith(cp, 'Cluster took too long to start', true);
        vi.restoreAllMocks();
    });
});
