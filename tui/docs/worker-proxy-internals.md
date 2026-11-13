# Internal: retained Worker support

Worker support is temporarily disabled by `TUI_FEATURES.workerProxy = false` in `src/features.ts`.
This is an internal release gate, not a CLI flag, environment variable, or user setting.

The gate hides the settings form, O/U shortcuts, help/footer entries, consent choice,
network recovery advice and import hints. The default service always reports proxy
consent as inactive and sends direct requests, even if `settings.json` contains an
old URL, Origin, authorization or direct-failure mark. Disabled proxy configuration
is not validated at startup, so stale settings cannot block the direct-only app.
Existing stored settings are retained during other configuration changes.

The implementation has not been deleted:

- `service.ts`: settings, exact URL/Origin consent scope, revocation, SDK headers.
- `app.ts`: settings form, explicit consent dialog and optional direct-only choice.
- Shared runner: same-challenge fallback, per-target failure marks, queue behavior.
- Tests explicitly inject `{ workerProxy: true }` into the service to exercise the
  retained path. Production startup uses the frozen default feature set.

To restore, enable the internal flag, rebuild, review/update user-facing docs and
run the enabled-branch tests as well as the default-path tests. No Worker backend
or Web frontend change is required for this gate.

When enabled, configure a Worker root URL ending in `/v1` and its allowed
`SITE_ORIGIN` (Origin only). The Node client supplies `Origin` and
`X-ModelTrace-Endpoint` only to the authorized proxy. Single-target requests use
that proxy; batch requests remain direct-first and retry the same challenge through
it only after a connectivity failure. HTTP errors, timeouts, cancellation and
invalid answers do not trigger fallback. Origin is not authentication; Worker
validation and mandatory rate limits remain unchanged.
