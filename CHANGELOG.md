# Changelog

## Unreleased

### Security

- Session ids are validated, so `/api/sessions/:id` can no longer read or delete JSON files outside the session folder
- New `API_TOKEN`. The server refuses to start on a non-loopback `HOST` without it when an LLM or session logging is enabled
- Loopback servers reject foreign `Host` and `Origin` headers
- Chat input is validated and trimmed to recent turns. Replies are capped by `MAX_OUTPUT_TOKENS`, and `REQUEST_TIMEOUT_MS` now applies
- A client disconnect stops the LLM call on `/api/chat/sync`
- Upstream LLM errors and stack traces are no longer sent to clients

## 0.1.0 — 2026-10-10

### Added

- Interruption-aware conversation controller with response epochs
- Demo dialogue provider and optional OpenAI-compatible streaming
- React UI with static synthetic avatar, PTT, interrupt, metrics
- Privacy defaults: no session recording, synthetic identity labeling
- Automated core and API tests, GitHub Actions CI
