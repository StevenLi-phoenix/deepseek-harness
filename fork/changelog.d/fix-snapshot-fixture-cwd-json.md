### Fixed
- SDK snapshot replay JSON-escapes the workspace path in recorded Sessions (2026-12-24): a path with a backslash, as on Windows, stopped `llm-replay` from loading and the replay asked the live DeepSeek endpoint instead.
