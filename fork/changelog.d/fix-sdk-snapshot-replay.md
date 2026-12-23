### Fixed
- SDK snapshot replay works on Windows and cannot reach a live model (2026-12-23): the workspace path went into recorded Sessions without JSON escaping, so `llm-replay` failed to load and the SDK server fell back to the live DeepSeek API. Replay now drops ambient provider keys and endpoints, and a scenario that asks for a live model fails with that reason.
