### Changed
- CI runs no test against a real model API (2026-12-23): the Python runtime build drops its installed-wheel real-API steps and no workflow passes `DEEPSEEK_API_KEY_EXTERNAL` to it, and the jobs of `e2e.yml` and `pi-ai-provider-e2e.yml` are switched off. The suites still run locally with a key.
### Fixed
- SDK snapshot replay works on Windows and cannot reach a live model (2026-12-23): the workspace path went into recorded Sessions without JSON escaping, so `llm-replay` failed to load and the SDK server fell back to the live DeepSeek API. Replay now drops ambient provider keys and endpoints, and a scenario that asks for a live model fails with that reason.
