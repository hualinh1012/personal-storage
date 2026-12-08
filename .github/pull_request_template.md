## Summary

<!-- What changes and why, in a few plain sentences. Link the ticket: Closes #… -->

### Architecture conformance

<!-- From docs/architecture/architecture-contract.md §3. Tick what applies; explain any box left unticked.
     Dependabot PRs are exempt. -->

- [ ] Ticket linked; it was `ready-for-agent` / `ready-for-human` (or the owner asked for it)
- [ ] Respects ADRs: none contradicted, or a new ADR is included
- [ ] Checks: the CI workflow is green (lint, type-check, tests, build, Terraform fmt/validate, SSM-list check, Trivy, ShellCheck, actionlint, docs indexes); new rules have tests
- [ ] Terraform: `terraform fmt -check -recursive infra` and `validate` pass (if `infra/` changed)
- [ ] IAM: permissions changed only in `infra/identity.tf`; UI hiding matches through `web/src/locationPolicy.ts` and its test table (if access changed)
- [ ] Pipeline policy: new AWS actions added to `ci/iam/`, re-attach noted for the owner (if resources changed)
- [ ] Playground: `?view=drive` checked at every `&access=` level, desktop and phone width (if UI changed)
- [ ] Docs: feature doc / system design / setup guide / deployment.md updated in this PR
- [ ] Security: no new way to run file content; no secrets; security assessment still accurate
- [ ] Requirements: affected ARS rows still Met, or their status updated
