// Prints what Chromium's NetLog recorded for the browser API WebSockets of one tester:
//   node netlog-ws.mjs <netlog.json[.gz]> <rpcId>
// Lists every NetLog source whose URL contains the rpcId, plus the sources those depend on
// (connect jobs, sockets), with event names, times and net errors.
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"

const [file, rpcId] = process.argv.slice(2)
if (!file || !rpcId) {
    console.error("usage: node netlog-ws.mjs <netlog.json[.gz]> <rpcId>")
    process.exit(1)
}
let raw = readFileSync(file)
if (file.endsWith(".gz")) raw = gunzipSync(raw)
const text = raw.toString("utf8")
let log
try {
    log = JSON.parse(text)
} catch {
    // a browser that didn't shut down cleanly leaves the events array unclosed
    log = JSON.parse(text.trimEnd().replace(/,$/, "") + "]}")
}

const name = (table, value) => Object.keys(table).find(k => table[k] === value) ?? value
const { logEventTypes, logSourceType, logEventPhase, netError, timeTickOffset } = log.constants
const phase = p => ({ [logEventPhase.PHASE_BEGIN]: "BEGIN", [logEventPhase.PHASE_END]: "END" })[p] ?? ""
const errName = code => name(netError, code)

const bySource = new Map()
for (const e of log.events) {
    if (!bySource.has(e.source.id)) bySource.set(e.source.id, [])
    bySource.get(e.source.id).push(e)
}

// sources that mention the rpcId, then everything they point to via source_dependency
const wanted = new Set()
for (const [id, events] of bySource) if (events.some(e => JSON.stringify(e.params ?? {}).includes(rpcId))) wanted.add(id)
for (let grew = true; grew; ) {
    grew = false
    for (const id of [...wanted]) {
        for (const e of bySource.get(id) ?? []) {
            const dep = e.params?.source_dependency?.id
            if (dep != null && !wanted.has(dep)) {
                wanted.add(dep)
                grew = true
            }
        }
    }
}

const ms = t => new Date(Number(timeTickOffset) + Number(t)).toISOString().slice(11, 23)
for (const id of [...wanted].sort((a, b) => a - b)) {
    const events = bySource.get(id) ?? []
    console.log(`\n== source ${id} ${name(logSourceType, events[0]?.source.type)}`)
    for (const e of events) {
        const p = { ...e.params }
        if (p.net_error != null) p.net_error = `${p.net_error} ${errName(p.net_error)}`
        const params = Object.keys(p).length ? " " + JSON.stringify(p).slice(0, 300) : ""
        console.log(`  ${ms(e.time)} ${phase(e.phase).padEnd(5)} ${name(logEventTypes, e.type)}${params}`)
    }
}
