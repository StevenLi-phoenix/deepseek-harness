#!/usr/bin/env node
// Rebuild fork/ci/coverage-times.json from the `coverage-blobs-*` artifacts of Fork CI runs.
//
//   gh run download <run id> -p 'coverage-blobs-*' -D /tmp/times/<run id>   (once per run, a few runs)
//   node fork/ci/refresh-coverage-times.mjs /tmp/times/<run id> [/tmp/times/<run id> ...]
//
// Each directory holds the nine `coverage-blobs-<n>/times.json` files of one run. A file's weight is the median of its
// durations across the runs given (milliseconds, whole numbers), so one run's stall does not decide where it lands.
// Fork CI copies the result to `.coverage-times.json` before each shard, where the coverage coordinator reads it to
// split the inventory into shards and each shard into partitions (scripts/coverage-partitions.ts). A test file missing
// from the table is weighed by its byte size, so a stale table costs balance and never coverage.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const runs = process.argv.slice(2)
if (runs.length === 0) {
  console.error('usage: refresh-coverage-times.mjs <directory of one run\'s coverage-blobs-*> [...]')
  process.exit(2)
}
const samples = new Map()
for (const run of runs) {
  const shards = readdirSync(run).filter(name => name.startsWith('coverage-blobs-'))
  if (shards.length === 0) throw new Error(`${run}: no coverage-blobs-* directory`)
  for (const shard of shards) {
    for (const { file, duration } of JSON.parse(readFileSync(join(run, shard, 'times.json'), 'utf8'))) {
      if (typeof file !== 'string' || !Number.isFinite(duration)) continue
      const list = samples.get(file) ?? []
      list.push(duration)
      samples.set(file, list)
    }
  }
}
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const table = {}
for (const file of [...samples.keys()].sort()) table[file] = Math.max(1, Math.round(median(samples.get(file))))
const out = join(dirname(fileURLToPath(import.meta.url)), 'coverage-times.json')
writeFileSync(out, `${JSON.stringify(table, null, 1)}\n`)
const total = Object.values(table).reduce((sum, value) => sum + value, 0)
console.log(`coverage-times: ${Object.keys(table).length} files, ${(total / 60_000).toFixed(1)} min of file time -> ${out}`)
