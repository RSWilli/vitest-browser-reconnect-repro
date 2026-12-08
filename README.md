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

## Fix check

Patching `waitForConnection()` in `node_modules` to wait for whichever attempt opens (the approach
of #10251) makes `npm run repro` pass in 2.7 s (the 2 s reconnect delay plus the test).
