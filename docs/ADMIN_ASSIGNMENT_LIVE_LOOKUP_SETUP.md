# Live production Owner Admin assignment lookup

Staging no longer imports or caches production Admin assignments. When a Game ID is not a staging-local Admin, the staging OwnerRegistry calls the fixed production endpoint `GET https://elias-bingo.elum199276kk.workers.dev/internal/admin-assignment-check?gameId=...`.

Production authenticates with a dedicated shared secret and queries its own OwnerRegistry. The response contains only `gameId`, `found`, `active`, and `checkedAt`; it never returns phone numbers, password hashes, salts, deposit accounts, or other Admin fields. Disabled and removed production IDs are rejected. Staging caches each room's result for at most five seconds and coalesces concurrent lookups, avoiding a central registry request for every player login. A production disable/removal is therefore reflected within five seconds. Network errors, malformed responses, missing secrets, and non-2xx responses fail closed.

## Cloudflare secret setup

Generate one high-entropy value of at least 32 random bytes (for example, `openssl rand -hex 32`). Set the exact same value as a **secret**, not a plain-text variable, named `STAGING_ADMIN_LOOKUP_SECRET` on both:
- Production Worker: `elias-bingo`
- Staging Worker: `elias-bingo-staging`

Cloudflare Dashboard → Workers & Pages → select Worker → Settings → Variables and Secrets → Add secret. Never commit the value or paste it into GitHub/chat.

## Rollout order

1. Configure the secret on both Workers.
2. Review and merge the production-only PR. The existing `deploy-worker.yml` workflow deploys production on pushes to `main`.
3. Verify production rejects missing/incorrect secrets and returns only the four documented fields for active, disabled, and unknown IDs.
4. Review and merge the staging-only PR. Its workflow deploys only the staging Worker.
5. Test a real active production Game ID in staging; disable a test Admin in production and verify staging rejects it; re-enable it if appropriate.

Do not merge/deploy staging before the production endpoint is deployed. No Admin records are copied or modified.
