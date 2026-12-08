# Browser mode: a tester whose first WebSocket drops fails after 60 s even though it reconnected

Deterministic reproduction for the `Cannot connect to the server in 60 seconds` failure
(see vitest-dev/vitest#10166). Versions: vitest, @vitest/browser and
@vitest/browser-playwright 5.1.2, playwright 1.65.2, Node 26.

## Run

```sh
npm install
npx playwright install chromium
npm run control   # passes in under a second
npm run repro     # fails after 60 s
```

`npm run repro` output:

```
[repro] dropping first tester socket 586eaa9f-…
[repro] passing tester socket 586eaa9f-…
⎯⎯⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯⎯⎯⎯
Error: Failed to run the test …/basic.test.js.
 ❯ node_modules/vitest/dist/chunks/index.6pLw0FLK.js:4824:17
Caused by: Error: Cannot connect to the server in 60 seconds
 ❯ BroadcastChannel.onReceived …/__vitest_browser__/orchestrator-DN2UN49N.js:383:31

 Test Files   (1)
      Tests  no tests
     Errors  1 error
   Duration  60.57s
```

## What the repro does

`vitest.config.js` has a small plugin that wraps the Vite HTTP server's `upgrade` event. It
destroys the first `/__vitest_browser_api__?type=tester` upgrade of each tester before the
handshake completes, which a flaky network, proxy or overloaded CI host can also do. Every other
connection passes through unchanged. `DROP_FIRST_TESTER_SOCKET=0` turns the plugin off.

The second line of the output shows that the client's reconnect 2 s later **succeeds**. The test
fails anyway.

## Cause

In `@vitest/browser/dist/client.js`, `registerWS()` creates a new `openPromise` for every
connection attempt, and `waitForConnection()` returns whichever one is current at call time:

```js
function registerWS() {
    openPromise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Cannot connect to the server in ${connectTimeout / 1e3} seconds`)), connectTimeout)
        ctx.ws.addEventListener("open", () => { resolve(); clearTimeout(timeout) })
    })
    ctx.ws.addEventListener("close", () => { if (--tries > 0) setTimeout(reconnect, reconnectInterval) })
}
function waitForConnection() { return openPromise }
```

The orchestrator's first message reaches the tester in the 2 s between the close and the
reconnect. The tester's message handler then awaits the first attempt's promise. The reconnect
replaces `openPromise` and resolves only the new one. The first promise never resolves, so its
60 s timer rejects it. The tester posts that error back, and the orchestrator reports it as
`Failed to run the test`.

## Seen in CI without any fault injection

In our CI (GitLab Docker runner, 16 cores shared by several concurrent jobs, Chromium from
`mcr.microsoft.com/playwright:v1.65.2-noble`) about 1 in 100 full runs of a 79-file Storybook
suite fails this way. We added logging that changes no behaviour. A plugin logs every upgrade
on the Vite HTTP server, and an inline script in each tester page wraps `WebSocket` and reports
its events over `sendBeacon`. A failing tester looked like this (seconds since start):

```
32.684  tester page requested
32.899  browser: ws#1 new
33.003  browser: ws#1 error +91ms readyState=3
33.111  browser: ws#1 close +91ms code=1006 clean=false
          (the server saw no upgrade and no clientError for ws#1)
35.277  browser: ws#2 new                       <- reconnect after 2 s
35.530  server:  upgrade + 101 for the same rpcId
36.844  browser: ws#2 open +617ms
~92.9   Failed to run the test …/Checkbox.stories.svelte
        Caused by: Error: Cannot connect to the server in 60 seconds
```

The reconnect worked, but the tester still failed after 60 s. That is the stale promise described
above. Three other testers opened their sockets within the same 200 ms and connected normally.

In a second failure we also recorded Chromium's NetLog (`--log-net-log`; `netlog-ws.mjs` prints the
entries for one tester). The NetLog has the reconnect: TCP connect, upgrade request, `101`, pings
until teardown. It has nothing for the first attempt. The network service never created a
WebSocket for it, while it created 180 others in that run, at most 48 open at once. So Chromium
rejected the first attempt between the page and the network service, 111 ms after
`new WebSocket`. Why it did is a separate question. Either way, a page's first WebSocket can fail
like this, and the tester must survive it once its reconnect succeeds.

## Fix check

Patching `waitForConnection()` in `node_modules` to wait for whichever attempt opens (the approach
of #10251) makes `npm run repro` pass in 2.7 s (the 2 s reconnect delay plus the test).
