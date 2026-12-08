import { defineConfig } from "vitest/config"
import { playwright } from "@vitest/browser-playwright"

// Closes the first WebSocket each tester iframe opens to the browser API before the
// handshake completes, the way a flaky network, proxy or overloaded host might. The
// client reconnects after 2 s and that connection succeeds, yet the test still fails
// after 60 s with "Cannot connect to the server in 60 seconds".
function dropFirstTesterSocket() {
    return {
        name: "drop-first-tester-socket",
        configureServer(server) {
            if (process.env.DROP_FIRST_TESTER_SOCKET === "0") return
            const dropped = new Set()
            const emit = server.httpServer.emit
            server.httpServer.emit = function (event, request, socket, ...rest) {
                if (event === "upgrade") {
                    const url = new URL(request.url, "http://localhost")
                    const rpcId = url.searchParams.get("rpcId")
                    if (
                        url.pathname === "/__vitest_browser_api__" &&
                        url.searchParams.get("type") === "tester" &&
                        !dropped.has(rpcId)
                    ) {
                        dropped.add(rpcId)
                        console.log(`[repro] dropping first tester socket ${rpcId}`)
                        socket.destroy()
                        return true
                    }
                    if (url.pathname === "/__vitest_browser_api__") {
                        console.log(`[repro] passing ${url.searchParams.get("type")} socket ${rpcId}`)
                    }
                }
                return emit.call(this, event, request, socket, ...rest)
            }
        },
    }
}

export default defineConfig({
    plugins: [dropFirstTesterSocket()],
    test: {
        browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
        },
    },
})
