# Security

Everything that comes from a repository or an issue is untrusted, and so is model output derived from it. CodePilot's controls keep that input from executing outside a sandbox, from reaching credentials, and from changing anything without a person's approval.

This page is an index. The canonical documents:

| Topic | Document |
| --- | --- |
| Every threat, its control, where it is implemented, and its status | [security/threat-model.md](security/threat-model.md) |
| The tests behind each threat, and the accepted risks with reasons | [security/test-coverage.md](security/test-coverage.md) |
| Trust boundaries, networks, and which component holds which secret | [architecture/deployment-topology.md](architecture/deployment-topology.md) |
| Deployment hardening checklist, the Docker socket, key rotation | [deployment.md](deployment.md#security-checklist) |
| Access model and sessions | [ADR 0003](decisions/0003-github-derived-access-and-opaque-sessions.md) |
| Sandbox design | [ADR 0007](decisions/0007-sandboxed-checks-and-bounded-repair.md) |
| How security and failure testing is organised | [ADR 0012](decisions/0012-security-and-failure-testing.md) |
| Credentials at rest | [ADR 0018](decisions/0018-credentials-at-rest.md) |
| Error responses and rate limiting | [ADR 0019](decisions/0019-api-error-format-and-rate-limiting.md) |
| Known accepted risks and the roadmap items that reduce them | [DEVELOPMENT-ROADMAP.md](DEVELOPMENT-ROADMAP.md#known-accepted-risks) |

## The short version

- Access to repositories comes only from GitHub, checked with the user's own token at sign-in; webhooks can revoke access but never grant it.
- Sessions are opaque and stored as hashes. No credential is stored at rest; installation tokens live in memory only.
- Repository code runs only in disposable containers: non-root, read-only, no capabilities, resource-limited, no credentials, and no network except the install step.
- The worker holds the host's Docker socket, which is root-equivalent: run CodePilot on a dedicated host or VM. A standard container is not a complete boundary for hostile code; wider use needs a hardened runtime.
- Plans and PR requests are human-gated, compare-and-set, and audited. PRs are drafts; the agent never merges.

Report a vulnerability privately to the repository owner rather than in a public issue.
