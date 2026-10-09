## Summary and linked scope

Closes/relates to Issue: #
Requirement / acceptance IDs:
Base SHA:
Head SHA:

## Authoritative contracts

- [ ] \`AGENTS.md\`, \`AI_CONTEXT.md\`, \`INDEX.md\` and relevant LOCKED documents were read.
- [ ] Included files and explicit non-scope are stated; no undocumented business decision was invented.
- [ ] No production credentials, active database changes, deployment, or paid provisioning.

## Change and security review

- [ ] Diff checked for unrelated files, generated artifacts, and secrets.
- [ ] Server permissions, tenant scope, immutable history, explicit commands, idempotency, and OCC remain enforced when applicable.
- [ ] Any CI/workflow permission or trigger change is described and reviewed.
- [ ] Existing telemetry/Telegram does not execute or leak untrusted PR code.

## Verification (cite run and commit)

| Check | PASS / FAIL / NOT RUN | Evidence (SHA, run URL, log) |
| --- | --- | --- |
| Lint / format / typecheck | | |
| Unit / integration / DB test | | |
| E2E / accessibility | | |
| Security / contract / regression | | |

Known risks and unverified conditions:

## Owner decision

- [ ] Draft PR only; not an authorization to merge.
- [ ] Merge requires separate explicit owner decision.
- [ ] Deployment, active DB mutation, secrets, spending, and auto-merge are out of scope unless separately authorized.
