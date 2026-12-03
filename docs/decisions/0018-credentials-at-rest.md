# ADR 0018: Credentials at rest

- Status: Accepted
- Date: 2026-12-03

## Context

The architecture principles ask for secure credential management, and the roadmap adds features (user settings, integrations) that could tempt someone to store a token or key in the database. Before that happens, this ADR records what is stored today and the rule for anything stored later.

What exists today, checked against the code and schema:

| Credential | Where it lives | Stored at rest? |
| --- | --- | --- |
| Session token (`cp_session`) | The browser cookie (`HttpOnly`, `SameSite=Lax`, `Secure` over https). PostgreSQL holds only its SHA-256 hash (`sessions.token_hash`), with expiry and revocation (ADR 0003) | Hash only |
| GitHub user OAuth token | Used inside the sign-in callback to identify the user and sync repository access, then discarded (`apps/api/src/auth/auth.controller.ts`) | No |
| GitHub App installation tokens | Minted on demand from the App key, cached in process memory until shortly before expiry (`packages/github/src/installation-token-cache.ts`), passed to git through `GIT_CONFIG_*` environment variables, never put in queue payloads, logs, or the database | No |
| GitHub App private key | A file mounted read-only into the API and worker (`deploy/secrets/github-app.pem` → `GITHUB_APP_PRIVATE_KEY_PATH`) | On the host's disk, mode 700 directory, not in the database or images |
| OAuth client secret, webhook secret, model provider keys, database and Redis passwords | `deploy/.env` (mode 600), loaded as environment variables | On the host's disk, not in the database or images |
| OAuth `state` | A short-lived `HttpOnly` cookie, compared in constant time | No |

The schema has no credential or token column (`docs/architecture/data-model.md`). Audit metadata is redacted before it is written (`apps/api/src/audit/redact.ts`), and logs mask token-shaped strings (ADR 0011).

## Decision

1. **The default is not to store credentials.** Prefer short-lived credentials minted on demand (as installation tokens are) and one-way hashes for anything only compared (as session tokens are). A feature that seems to need a stored secret must first show why minting or hashing does not work.
2. **Any secret that must be stored uses envelope encryption.**
   - Each value is encrypted with AES-256-GCM under a fresh random data key and a 96-bit random nonce. The data key is encrypted (wrapped) by a key-encryption key that lives in a KMS or secret store (for example a cloud KMS, HashiCorp Vault Transit, or, for the single-host deployment, a key file mounted like the GitHub App key), never in the database or the application's environment file.
   - The stored record holds the ciphertext, nonce, authentication tag, wrapped data key, and the **key id** of the key-encryption key. The table and column names, plus the row id, are bound as additional authenticated data, so a ciphertext copied to another row or column fails to decrypt.
   - Decryption happens only in the process that uses the secret, at the moment it is used. Plaintext is never logged, returned by the API, put in a queue payload, or sent to the web app; API responses show at most that a secret is set and when.
3. **Rotation is designed in.** New writes use the current key id. Rotating the key-encryption key re-wraps data keys without touching ciphertext; a background job re-wraps old rows and the old key is retired once no row references its id. Revoking a stored secret deletes its row; it is not kept for history.
4. **One shared implementation.** Encryption lives in one small module with its own tests (round trip, tampered ciphertext, wrong AAD, unknown key id, rotation). No feature module calls a cipher directly.
5. **Review gate.** A schema change that adds a column holding a secret needs an Architect review referencing this ADR, a threat-model row, and a coverage-matrix entry.

## Consequences

- Today nothing changes in code: no credential is stored, and this ADR documents why that is safe and how to keep it so.
- A database dump today exposes no usable credential (session hashes cannot be replayed as cookies). The host's `deploy/.env` and `deploy/secrets` remain the sensitive files, protected by host access and file modes ([deployment.md](../deployment.md#security-checklist)).
- The first feature that stores a secret carries the cost of the encryption module and a key-management dependency. For the single-host deployment that can be a mounted key file; a multi-host deployment needs a real KMS.
- Environment-file secrets are shared by `migrate`, `api`, and `worker` (see [deployment-topology.md](../architecture/deployment-topology.md#who-holds-which-secret)). Narrowing that is a deployment change, outside this ADR.
