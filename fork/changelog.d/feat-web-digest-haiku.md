### Changed
- The `web_fetch` page digest runs on Claude Haiku 5.5 through llmgateway (`anthropic/claude-haiku-5-5`, its own key `LLMGW_DIGEST_API_KEY` limited to that model and USD 2 a day) instead of Gemma 4 E4B on the mini (2026-12-13): the local model failed 35 of 182 requests on 2026-12-13 and took 68 s at the median; `tool-web` `fetchDigest` gains an optional `temperature`, sent only when set.

### Removed
- The mini's `digest-llm` service (2026-12-13): its declaration under `fork/deploy/digest-llm/`, the `service-ops` entry, and `VLLM_DIGEST_URL` from `remote-services.env`.
