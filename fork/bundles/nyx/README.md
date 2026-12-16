---
description: "Profile layer for the Nyx desktop companion: the device hub its Mac app attaches to and the `nyx` preset with computer use on the windows bound there."
kind: "package-bundle"
---

# @deepseek-ai/nyx

English | [中文](README.zh.md)

## Summary

This layer mounts what the Nyx desktop companion on the owner's Mac talks to. The Mac app attaches to the device hub over the Remote API and declares the Sessions it serves; Agents in the `nyx` preset then operate the windows the owner bound in Nyx with the official CUA tool, whose native connections run on that Mac. No other preset gets computer use.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

### Install into the event profile

The layer ships with this repository: `fork/deploy/setup-profile.sh` links every directory under `fork/bundles/` into `$DSH_HOME/profiles/event/node_modules/@deepseek-ai/` and writes the profile manifest, so a deploy mounts it without a per-deployment edit. To add it by hand, link it and name it at the end of `dsh.profile.bundles`.

### What you get

| Row | Package | What it mounts |
|---|---|---|
| `nyx-device` | `@deepseek-ai/dsh-nyx-device` | the Remote namespace `nyx` (`attach`, `devices`) a Nyx app connects to |
| `preset-nyx` | `@deepseek-ai/dsh-agent-preset` | preset `nyx`: the `standard` preset's rows with Nyx's persona, plus a `cordis:group` isolating `computerUse` and `cuaAccess` that holds the computer-use registry and the `@deepseek-ai/dsh-nyx-device/cua` provider |

### What it needs

The skeleton's agent registry and preset registry, and a Nyx app on the owner's Mac that signs in with the owner's browser cookie. The Linux Host starts no helper and needs no macOS permission.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The rows depend on no other feature layer, so they mount last. The preset's computer-use rows sit in an isolated group because a preset revision is one standing composition shared by its Agents: the group keeps this preset's registry and CUA access service out of the root, so the provider reaches no Agent outside `nyx`. `packages/fork/nyx-device/tests/bundle.spec.ts` proves that across every fork layer and the Web presets, and `tests/cua.spec.ts` mounts the preset and checks the tool rosters. `fork/bundles/event/README.md` holds the mount order.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Nyx device package](../../../packages/fork/nyx-device/README.md)
- [CUA tool](../../../packages/experimental/cua/README.md)

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- The preset copies the `standard` rows; `tests/bundle.spec.ts` fails when the two lists drift.
