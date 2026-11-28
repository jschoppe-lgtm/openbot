### Added

- The three dedicated Honcho connectors require owner approval for each `ops_write` call, including in Full access mode. Reads do not require approval. Writes are refused when approval expires or the request, agent, assignment, settings or active turn changes.

- This host gate applies to `honcho-ops-sharp`, `honcho-ops-codex` and `honcho-ops-claude` at the configured NUC endpoint. The shared `honcho-ops` connector is unchanged.
