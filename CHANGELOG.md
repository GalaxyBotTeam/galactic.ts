# Changelog

## 3.1.2 (PROCESS_KILLED fires for every stopped cluster again)

Update the instances; the Bridge is not affected.

### Fixed

- `PROCESS_KILLED` fires again when a cluster answers `SELF_DESTRUCT` and exits on its own, which is
  how a cluster leaves an instance during a move. Since 3.0.0 it only fired when the cluster had to
  be SIGKILLed, so per-cluster state kept on this event (timers, cron jobs) outlived the process and
  kept sending to it. After a clean exit the event comes once the process has exited, with
  `processKilled` set to `false`.

## 3.1.1 (restarts no longer hang on a long-running Bridge)

Update the Bridge; instances pick the fix up with their next update.

### Fixed

- `rollingReload` and `sequentialRestart` no longer stop for good at "restart" on a Bridge that has
  run for days. net-ipc 2.2.2 shares one backpressure queue between all connections of a process,
  so a write left behind by an instance that disconnected made every later `close()` wait forever,
  including the one that ends a stopped instance's connection. Every connection now has a queue of
  its own, settled in full on `drain` and rejected when its socket closes.
- Closing the connection of a stopped instance gives up after 5 seconds and destroys the socket.
- A restart step fails with `RestartStepError` if stopping the instance takes longer than the step
  timeout plus 60 seconds, instead of waiting without end.

## 3.1.0 (events are handled once during a move)

Update the Bridge and all instances together. An instance of an older version logs the new
`CLUSTER_SERVING` message as unknown, and its clusters keep handling every event.

### Added

- `Cluster.serving` and the cluster event `SERVING`: while a cluster moves, only one of its two
  processes serves. The new process starts without serving and takes over when it is ready; the
  old one stops serving as soon as it is asked to stop, before `onSelfDestruct`. Return early from
  your event handlers while `serving` is `false`. See "Handling Events Once During a Move" in the README.
- `ClusterProcess.serving` and `ClusterProcess.setServing()` on the instance side.
- Bridge message `CLUSTER_SERVING` and the `serving` field of `CLUSTER_CREATE`; `SERVING` in the
  environment of a cluster process.

### Fixed

- A bot that checks `cluster.serving` no longer handles events twice while galactic moves a
  cluster (`rollingReload`, draining, rebalancing, `Bridge.moveCluster`). Before, both processes
  handled member joins and leaves during the whole start of the new process, and the new process
  replayed every other event discord.js held back until `clientReady`, which the old one had
  already handled.

## 3.0.0

First stable release of 3.0.0, with the same code as 3.0.0-pre.9. Install with
`npm install galactic.ts`. Coming from 2.1.x, read the entries below from 3.0.0-pre.1 upwards. In
short:

- `EventManager` takes a transport instead of three callbacks. See "Migrating
  `new EventManager(send, on, request)`" under 3.0.0-pre.1.
- Status fields are read-only getters, and `Bridge.on()` / `BotInstance.on()` add listeners
  instead of replacing them.
- `Bridge.restartAll()` restarts instances through `sequentialRestart` or `rollingReload`. The
  Bridge chooses the standby instance (`standbyInstances`).
- Cluster starts follow `max_concurrency` (large bot sharding), and requests keep working while a
  cluster moves (`servingConnection`).
- Instances can keep their clusters while the Bridge restarts (`disconnectPolicy`).

Update the Bridge and all instances together. Since 3.0.0-pre.5 a cluster on an older version
crashes when the Bridge asks it for a heartbeat while it starts.

## 3.0.0-pre.9

### Fixed

- After a resume the Bridge frees every cluster still assigned to a previous connection of the
  instance that it did not report, and forgets an old process of it. Before, a cluster moving onto
  an instance that was stopped through `INSTANCE_STOP` stayed `starting` on the closed connection
  forever, because the stop removes the instance before its disconnect arrives.
- A cluster still on a previous connection that the instance reports is taken back.
- A cluster moving onto an instance that loses the Bridge is not reserved; its old process serves it.
- The standby role after a resume only goes to a `ready` instance, not to one that is stopping.

## 3.0.0-pre.8 (clusters outlive a Bridge restart)

Update the Bridge and all instances together to use the new option. Mixed versions keep working
with the old behaviour: an older instance stops its clusters on a disconnect, and a newer instance
stops the clusters an older Bridge cannot take over.

### Added

- `BridgeOptions.disconnectPolicy` (new last `Bridge` constructor argument) and
  `Bridge.setDisconnectPolicy()`: the Bridge decides whether instances stop their clusters when they
  lose it (`{ keepClusters: false }`, the default), keep them for `timeoutMs`, or keep them until it
  is back (`{ keepClusters: true }`). See "Keeping clusters while the Bridge is away" in the README.
- After every connect a `ManagedInstance` reports the clusters it still runs (`INSTANCE_RESUME`);
  the Bridge takes over free or reserved ones and the instance stops the rest.
- `BridgeOptions.resumeWindowMs` (default 20 seconds): while the policy keeps clusters, the Bridge
  waits this long after its start before it starts clusters itself.
- Bridge events `CLUSTER_RESERVED`, `CLUSTER_RESERVATION_EXPIRED`, `INSTANCE_RESUMED`; instance events
  `INSTANCE_DISCONNECT_POLICY`, `BRIDGE_CLUSTERS_KEPT`, `INSTANCE_RESUMED`.

### Changed

- A `ManagedInstance` connects again 10 seconds after net-ipc gave up its own retries, and after a
  failed first connect, instead of staying disconnected for good. It does not after the Bridge
  stopped it.
- The Bridge gives an instance new clusters only after it reported the ones it still runs. Instances
  of older versions count as reported at once.
- An instance that holds clusters after a resume loses the standby role; an empty instance takes it.

## 3.0.0-pre.7 (the Bridge picks the standby)

### Changed

- The Bridge decides which instance is the standby. Pass the number of standbys as the last
  `Bridge` constructor argument (`standbyInstances`, default 0). A new instance becomes standby
  while one is missing, unless no other instance could hold clusters.

### Removed

- The `standby` argument of `ManagedInstance` and the matching connect flag. An instance can no
  longer choose its role. `ManagedInstance.standby` and `INSTANCE_STANDBY` still report it.

## 3.0.0-pre.6 (safer restart routines)

### Added

- `RestartOptions.minRestartIntervalMs` (default 65 seconds, 0 turns it off): a restart waits until
  this long after the instance last stopped. Pelican's Wings leaves a server offline if it exits
  again within 60 seconds, so a second routine right after the first ran into `stepTimeoutMs`.
- `RESTART_STEP` reports `{ kind: 'wait', instanceID, ms }`. Handle this kind if you switch over
  `step.kind`.

### Fixed

- `Bridge.restartAll()` rejects if an instance from the start of the routine is gone at its end,
  instead of reporting success.

## 3.0.0-pre.5 (large bot sharding, moves without downtime)

Update the Bridge and all instances together: the Bridge now asks starting clusters for
heartbeats, and a cluster on an older version crashes if that happens before it has a client.

### Added

- `BridgeClusterConnection.servingConnection`: the instance that answers for a cluster. During a
  move that is the old instance until the new cluster is ready. Use it instead of checking
  `connectionStatus` to tell whether a cluster can be reached: `starting` covers a first start,
  where nothing answers, as well as a move, where the old process still does.
- Heartbeats also run while a cluster starts, so `heartbeatResponse.shardPings` shows every shard
  on its way to ready, with discord.js' status. It stays empty until the cluster has a client. A
  starting cluster that does not answer yet is not counted as a missed heartbeat.
- The Bridge reads `GET /gateway/bot` on start and before every restart routine and emits
  `GATEWAY_INFO`. `ERROR` reports too few shards, too few session starts left, and on large bot
  sharding a shard count that is not a multiple of `max_concurrency`.
- Close code 4010: the cluster reports it and the Bridge stops starting clusters until it is
  restarted. Assign `cluster.client` before the client logs in.

### Changed

- Cluster starts follow `max_concurrency` across all instances. A cluster with several shards in
  one rate limit key now blocks that key for all of its identifies, 6.5 seconds each (Discord's
  5 second window plus the jitter of discord.js). Bots with `shardsPerCluster` above
  `max_concurrency` start slower than before, but within the limit.
- `moveAllClusters`, draining and `Bridge.moveCluster` wait for their identify slot instead of
  starting all clusters at once.
- `Bridge.restartAll` is `async` and reads the gateway limits first.
- `Bridge.sendRequestToGuild` and requests between clusters go to `servingConnection`, so they
  keep working during a move. `sendRequestToGuild` now rejects during a first start instead of
  reaching a process that is not ready. Requests the old process has not answered about 250 ms
  after the new cluster is ready still fail.

### Fixed

- A cluster answers heartbeats before it has a client instead of crashing.
- `oldConnection` is cleared when the old process or its instance goes away during a move.

## 3.0.0-pre.4

Do not use. Published from the wrong commit, it contains the code of 3.0.0-pre.2.

## 3.0.0-pre.3 (rotating standby)

### Changed

- `rollingReload` moves every cluster exactly once. The final move back off the standby is gone:
  the standby role follows the empty instance, so the last restarted instance becomes the new
  standby. The `standby` flag now only sets the starting point; a role moved by a routine wins
  over it on reconnect until the Bridge restarts.

### Added

- `RestartContext.transferStandby(fromID, toID)` for custom routines.
- `BridgeInstanceConnection.setStandby()`; `standby` is now a getter.
- `INSTANCE_STANDBY` message and `ManagedInstance` event: the Bridge reports the current role on
  every connect and role change. `ManagedInstance.standby` follows it. Instances on an older
  version ignore the message with a warning.
- `RESTART_STEP` reports `{ kind: 'standby', from, to }`. Handle this kind if you switch over
  `step.kind`.

## 3.0.0-pre.2 (restart routines)

### Added

- `Bridge.restartAll(routine?, options?)` restarts every connected instance through a pluggable
  `RestartRoutine`; ships `sequentialRestart` (default) and `rollingReload`. Each step has a
  timeout (`stepTimeoutMs`, default 10 minutes) and fails with `RestartStepError`.
- `standby` connect flag (last `ManagedInstance` constructor parameter): the balancer never puts
  clusters on a standby instance; `rollingReload` uses it as a buffer.
- `RESTART_STEP` bridge event.

### Deprecated

- `Bridge.stopAllInstancesWithRestart()` → `restartAll()`.

### Fixed

- Restarts wait for the instance to reconnect instead of a flat 10s delay.
- `InstanceStopCoordinator.waitForDrain()` no longer polls forever; it takes an optional timeout.

## 3.0.0-pre.1 (architecture rework)

Install with `npm install galactic.ts@next`. The wire protocol message types are unchanged from
2.1.x.

### Migrating `new EventManager(send, on, request)`

This is the only source-level break in GalaxyBot and GalaxyBridge (both `WhitelabelInstance`s).
Pass a transport and register the handlers afterwards:

```ts
// net-ipc Client side
const eventManager = new EventManager(new NetIpcClientTransport(client));
// net-ipc Connection side: the Server demuxes, so forward with transport.dispatch(raw)
const transport = new NetIpcConnectionTransport(connection);
const eventManager = new EventManager(transport);

eventManager.onMessage((message) => { /* ... */ });
eventManager.onRequest((message, timeout) => { /* ... */ });
```

`NetIpcClientTransport` subscribes to the client's `message` event itself. Remove any existing
`client.on('message', (m) => eventManager.receive(m))`, otherwise every request is handled twice.

### Breaking changes

- `BridgeInstanceConnection.connectionStatus`, `BridgeClusterConnection.connectionStatus` and
  `ClusterProcess.status` are read-only getters backed by a guarded state machine. Assigning
  them is a compile error; use the `mark*()` methods instead.
- `EventManager` now takes a `Transport` (`new EventManager(transport)`) instead of three
  callbacks, and is generic over the message/request protocol types.
- `HeartbeatResponse.memory.usage` is typed `string` (it always was a string at runtime).
- `ClusterEventListeners.request` receives the request timeout as a fourth argument.
- `Bridge.on()` / `BotInstance.on()` for typed events now *add* a listener (Node `EventEmitter`
  semantics) instead of replacing the previous one. Use `off()` to remove. (`Cluster.on()` and
  the `message` / `request` handlers of `BotInstance` still replace.)

### Deprecated (still exported, will be removed in a later major)

- `BridgeConnectionStatus` → `ManagedInstanceConnectionStatus` (members are string-valued now).
- `BridgeEventListeners` → `BridgeEvents`.
- `BotInstanceEventListeners` → `BotInstanceListeners`.
- `BridgeInstanceConnection.onMessage()` / `.onRequest()` / `.messageReceive()` →
  `eventManager.onMessage()` / `eventManager.onRequest()` / `dispatch()`.

### Added

- `Bridge.off()`, `BotInstance.off()`.
- `NetIpcClientTransport` and `NetIpcConnectionTransport` are exported, so an `EventManager` can
  be used over net-ipc outside of `Bridge` / `ManagedInstance`.
- `StandaloneInstance` and `ManagedInstance` accept an optional `env` constructor argument (last
  parameter) whose variables are merged into the environment of forked cluster processes. Forked
  clusters still do not inherit `process.env` by default - pass it explicitly if needed. The
  variables galactic sets itself (`TOKEN`, `CLUSTER_ID`, ...) always take precedence.
- `StandaloneInstance` restarts crashed clusters with exponential backoff (1s doubling, capped
  at 60s) and emits `ERROR` once a cluster crash-loops more than 5 times in a row.
- Typed wire protocol (`protocol/process.ts`, `protocol/bridge.ts`) with compile-time
  exhaustiveness checks in every router.

### Fixed

- Unknown message/request types from a peer on another version are dropped / rejected
  instead of crashing the process.
- `ManagedInstance` survives net-ipc emitting `status` 4 followed by `close` for one drop.
- `CLUSTER_READY` from a cluster that is already being killed is ignored.
- `killProcess()` no longer runs twice per teardown (double `CLUSTER_STOPPED`, double restart).
- `Bridge.moveCluster()` validates its input and throws a descriptive error.
- Heartbeat CPU sampling measures a real 500ms window.
