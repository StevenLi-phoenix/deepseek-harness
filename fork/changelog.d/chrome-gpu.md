### Added
- `headless-browser` `channel` (`chromium` or `chrome`, default `chromium`) and `gpu` (`swiftshader` or `angle-egl`, default `swiftshader`) (2026-12-08): on the container host the browser is the pinned Google Chrome 158 (`navigator.userAgentData` carries the `Google Chrome` brand) and draws WebGL on the host's Intel GPU through ANGLE's EGL backend (WebGL reports the HD Graphics 530, not SwiftShader). `compose.yaml` gives `dsh-event` `/dev/dri/renderD128` and `/dev/dri/card0` and their groups (`DSH_GPU_*`, defaults 991 and 44); after the launch the plugin reads the WebGL renderer and logs one warning when it runs in software, and the browser starts either way. The mini and other hosts keep Chromium and software WebGL.

### Changed
- The identity's launch no longer sets the context `locale` and no longer keeps Playwright's `--disable-popup-blocking` (2026-12-08): the locale override is a CDP override a Web Worker does not see (the bot-detector page's `workerConsistency` row) and narrowed `navigator.languages` to `["en-US"]`; `--lang=en-US` stays, languages are `["en-US","en"]` in the page and the Worker. On the bot-detector page the container's browser has no red or yellow row left except `popupBlocking`, which the plugin's own tab activation keeps yellow.
- The container host's profile layer sets `cdpStealth: true` again, as live: the image carries the patched `playwright-core` since #60.

### Deploy
- Once on the container host before the upgrade: install `fork/deploy/container/compose.yaml` into `/srv/dsh-event/` (the upgrade unit does not), with `DSH_GPU_RENDER_GID` and `DSH_GPU_VIDEO_GID` in `.env` if the host's `render` and `video` group IDs are not 991 and 44 (RUNBOOK, "Browser identity").
