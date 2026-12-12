---
description: "Settings section showing the Host machine's CPU, memory, power, temperature, and disk usage per volume, refreshed every five seconds while open; macOS reads macmon without sudo, Linux reads /proc and /sys."
kind: "package-reference"
---

# @deepseek-ai/dsh-sysmon

English | [中文](README.zh.md)

## Summary

See how the machine running dsh is doing from any browser, without a terminal. **Settings → System status** shows service and host uptime, CPU usage and load, memory with swap and the service's control group limit, power and temperatures (or temperatures alone), and one bar per volume, amber from 85% and red from 95%. It refreshes every five seconds while open and keeps the last reading if the Host stops answering. Each platform reads its own sources: macmon without sudo on macOS (without it the card says how to install it), `/proc` and `/sys` on Linux.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the row next to the Web bundles; the fork event bundle mounts it. It needs the settings shell (`@deepseek-ai/dsh-client-ui-settings-general`, which declares the `settings.section` list) and, on the Host, the `connection` service, both of which the Web bundles compose.

```yaml
- id: sysmon
  name: '@deepseek-ai/dsh-sysmon'
```

| Field | Default | Meaning |
|---|---|---|
| `macmonPath` | unset: `<home>/bin/macmon` when it exists, else `/opt/homebrew/bin/macmon` | macOS only: absolute path of the [macmon](https://github.com/vladkens/macmon) binary that reads power, temperature, and memory. Linux ignores it and logs a warning |
| `mounts` | macOS: `/System/Volumes/Data` (`Internal`), `/Volumes/MiniSSD` (`MiniSSD`); Linux: `/` (`System disk`) | Volumes to show, in order: `mount` (the mount point) and `label`. A mount that cannot be read is shown as unavailable with the reason; a mount on a filesystem an earlier mount already showed joins that row |
| `cacheMs` | `2000` | How long the Host serves a snapshot from cache; `?fresh=1` bypasses it at most every 2 s |

The Host's platform picks the sampler when the plugin loads; another platform fails the load. On macOS, install macmon for the user the service runs as: `brew install macmon`, or a release binary in that user's `~/bin`. Without it the section still shows CPU, disks, and an approximate memory figure (total minus free pages, which counts the macOS file cache as used). Linux needs nothing installed.

To check what the page shows, read the route it polls: `GET /api/sysmon` (`?fresh=1` for a new sample) on the Web server, signed in like the page. `sources.platform` names the sampler; on Linux, `sources.cgroup`, `sources.temperature`, and `sources.power` name the kernel interfaces read, `memory.limit` is the control group's `{ used, max }`, `temperature` lists `{ name, celsius }`, `uptime` is `{ service, host }` in seconds, and each `disks` row lists in `otherMounts` the mounts it stands for.

The page ends with the [All settings](../plugin-config/README.md) card for this plugin's `sysmon` entry, so the fields above can be changed from the page.

The Host also writes its own memory to the service log when the plugin loads and every five minutes: `sysmon: service heap <used> MB used of <limit> MB limit (<share>%); <live> MB live after the last full collection (<n> s ago); outside the heap <external> MB (array buffers <n> MB); resident <rss> MB` (`no full collection yet` until V8 has run one). The used heap counts garbage V8 has not collected yet, which with a limit of several gigabytes can be twice what is live; the heap right after the latest full (mark-compact) collection is what the service holds. The line is a warning from 85% of V8's heap limit, so heap pressure shows before V8 stops the process with `Reached heap limit`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host half registers `GET /api/sysmon` on the connection, so the `/api` sign-in check guards it. Its resolve step maps `process.platform` to one platform sampler, `darwin` to macOS and `linux` to Linux, and fills `mounts` with that platform's defaults when unset. Every sample reads `os.cpus()` ticks, `os.loadavg()`, the host's `os.uptime()` and the process's `process.uptime()`, and `fs.statfsSync()` for each mount, around the platform sampler's own reading. CPU usage is the non-idle share of the ticks since the previous sample when that is under 30 s old, else across the platform reading itself; without either window it is `null`. Every reading the Host could not take is `null` or an empty list, never `0`. A sample never throws: a mount that fails `statfs` goes to `skippedMounts` with `not found`, `not permitted`, or `unreadable`, and a missing source is named in `sources`. Each state change is logged once. Snapshots are cached for `cacheMs` and shared while in flight.

- **macOS** runs `macmon pipe -s 1 -i 500` through `execFile` with fixed arguments, a 5-second timeout, and a 1 MiB output cap (no shell; nothing from the request reaches the command) and takes only finite numbers from its JSON line: whole-machine power with CPU, GPU, and ANE parts, the CPU and GPU die temperatures, and memory. Zero watts in a virtual machine becomes `power: null`. macmon's state is `sources.macmon` (`ok`, `missing`, `failed`); without a reading, memory is total minus free pages, marked `estimate: no-macmon`.
- **Linux** reads text files and takes only numbers. Memory used is `MemTotal − MemAvailable` from `/proc/meminfo`, exact; a kernel without `MemAvailable` gives `MemTotal − MemFree − Buffers − Cached` (`estimate: no-mem-available`), and an unreadable file Node's figures (`estimate: meminfo-unreadable`). The control group comes from `/proc/self/cgroup`: on cgroup v2 the nearest group from the process's own up to the root whose `memory.max` is a number, with its `memory.current`; on v1 `memory.limit_in_bytes` and `memory.usage_in_bytes` at the process's path or the controller root, a limit of 2^62 or more meaning none. Temperatures come from `/sys/class/hwmon`: only the CPU chips' sensors (`coretemp`, `k10temp`, `zenpower`, `cpu_thermal`) when one reports, else every chip's, each named by its `temp<n>_label` or `<chip> temp<n>`, and readings outside 0–200 °C dropped; without any, `/sys/class/thermal` zones named by `type`. Power is the sum of the readable `package-*` RAPL zones in `/sys/class/powercap` with their subzones as parts, measured against the previous sample's counters when they are under 30 s old, else across 500 ms; counters only root may read mean no power.

A volume's `used` is everything not available to the Host user (`total − bavail × bsize`), so `used + free = total`. On APFS this is the container's use, which is what fills up. Two mounts whose `statfs` block size, block counts, and inode counts all match are one filesystem, such as a container's overlay root and a volume on the same host disk: the later mount joins the earlier row's `otherMounts`.

The browser half registers one `settings.section` entry (`sysmon`, after the built-in sections) through `ctx.slots.inject`, as the upstream pages do, so it follows the settings shell's lifetime. The shell mounts only the open section, so the section polls the document-relative `api/sysmon` every 5 seconds while it is open and the page is visible, and stops when it closes. One `ResourceLoader` from `@deepseek-ai/dsh-settings-kit` shares a request in flight; a failed request keeps the last snapshot and the status line says when it was taken.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Host half: configuration, the cached `/api/sysmon` route |
| [`src/resolve.ts`](src/resolve.ts) | The resolve step: platform, default volumes, path checks, and building the sampler |
| [`src/sampler.ts`](src/sampler.ts) | One sample: the platform sampler interface, CPU tick deltas, uptimes, disks, cache, and change logging |
| [`src/macos.ts`](src/macos.ts) | The macOS sampler over macmon, with the free-pages memory estimate |
| [`src/linux.ts`](src/linux.ts) | The Linux sampler over `/proc/meminfo`, the control group, hwmon or thermal zones, and RAPL |
| [`src/macmon.ts`](src/macmon.ts) | Running macmon and parsing its JSON line |
| [`src/snapshot.ts`](src/snapshot.ts) | Snapshot types and the route path, shared by both halves |
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: dictionaries, the loader, the Settings section registration |
| [`src/client/sysmon.ts`](src/client/sysmon.ts) | The poll period and the check of the route's answer; the store, loader, poller, and shared read are `@deepseek-ai/dsh-settings-kit`'s |
| [`src/client/cards.ts`](src/client/cards.ts) | Card contents, units, and threshold colours from a snapshot |
| [`src/client/SystemStatus.tsx`](src/client/SystemStatus.tsx) | The section |

This is a fork-local package; see [`../UPSTREAM.md`](../UPSTREAM.md).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Settings domain](../../client/ui-settings/README.md) — the `settings.section` slot this section fills
- [provider-balance](../provider-balance/README.md) — the fork's other browser package, whose route and card this one follows

-----

<a id="model-experience"></a>
## Model Experience

None, as the section is browser chrome; nothing here reaches a model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Power needs macmon on Apple Silicon or readable RAPL counters on Linux** — most kernels let only root read `energy_uj`, so a Linux host usually shows temperatures alone; a host without sensors says so.
- **macOS and Linux only** — another platform fails the plugin's load.
- **Identical twin volumes** — two distinct filesystems with the same size and exactly the same free blocks and inodes, such as two freshly formatted disks of one model, show as one row.
- **Container use, not volume use** — APFS volumes share their container's space, so a bar shows how full the container is; `df` reports each volume's own files.
- **A leftover mount point** — a directory left at an unmounted path reports the filesystem it sits on; macOS removes `/Volumes/<name>` on unmount, so this is rare.
- **Only while open** — nothing is sampled, kept, or alerted on while nobody has the section open.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is non-authoritative working context: undecided directions and notes for maintainers. Shipped behavior and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

- A market search (`dsh-plugin-sourcing`) found 13+ system monitors; none fit: their routes had no sign-in check, and none read macOS disks per volume or power.
- References, read and not run: [MM998LI/dsh-dock-vitals](https://github.com/MM998LI/dsh-dock-vitals) (MIT) for fixed-argument `execFile` and sampling only when asked; [weihaobin0818-lgtm/dsh-system-monitor](https://github.com/weihaobin0818-lgtm/dsh-system-monitor) (MIT) for per-mount `statfs`; [vladkens/macmon](https://github.com/vladkens/macmon) (MIT) as the power source.
- On the Mac mini, macmon 0.10.0 is installed for `dsh-runtime` at `/Users/dsh-runtime/bin/macmon`.
- The Linux container host has no RAPL zone and a 5 GiB cgroup v2 limit; `fork/deploy/container/linux-overrides.yml` lists only the home volume, because the overlay root sits on the same disk.

</details>
