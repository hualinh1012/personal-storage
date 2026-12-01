# Personal Storage (Family Drive): the factory's map

How the factory finds its way around this product. Each entry is a link to the product's own doc plus at most one line; the product's docs are the source of truth, and this map only points at them. This is a single-repo product: the repo is its own workspace (`path: .` in `repos.yaml`).

## Source of truth

The product's docs win on product facts. Product rules stricter than the factory's apply; looser ones are ignored, and runs say so. The factory's hard rules always hold.

## Git flow

- Branching and release doc: [`AGENTS.md` → Branches](../AGENTS.md#architecture-in-brief). In `repos.yaml`: `branch` `develop`, `release_branch` `main` (a person merges `develop` into `main` with a merge commit; no release or hotfix branches).
- Branch names, commit messages, PR rules the product requires: every PR description carries the [Architecture Contract](../docs/architecture/architecture-contract.md) checklist.

## Workflows

- PR checks: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), mirrored in `commands` (Trivy, ShellCheck and actionlint run in CI only).
- Release and deploy: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml), run by hand and approved by a person ([ADR 0017](../docs/adr/0017-github-actions-starts-codepipeline-with-oidc.md), [ADR 0018](../docs/adr/0018-deploys-run-only-by-hand.md)); operating it in [`docs/deployment.md`](../docs/deployment.md). Mirrored in `deploy.verify`.
- Review and approval rules: both `develop` and `main` need a pull request ([`AGENTS.md`](../AGENTS.md#architecture-in-brief)); a person merges and deploys.

## Docs

- Specs, ADRs, glossary, conventions: specs are issues in the tracker; [`docs/adr/`](../docs/adr/README.md), [`GLOSSARY.md`](../GLOSSARY.md), [`AGENTS.md` → Conventions and Docs](../AGENTS.md#conventions), [`docs/features/`](../docs/features/) (one doc per feature, updated in the same PR), [docs index](../docs/README.md).
- Product brief, baseline, target, roadmap: [`docs/product/brief/`](../docs/product/brief/README.md), [`docs/product/roadmap/`](../docs/product/roadmap/README.md), [`docs/architecture/baseline/`](../docs/architecture/baseline/README.md), [`docs/architecture/target/`](../docs/architecture/target/README.md).

## Architecture

- Architecture docs: [`system-design.md`](../docs/architecture/system-design.md), [architecture definition](../docs/architecture/architecture-definition.md), [requirements](../docs/architecture/architecture-requirements.md), [Architecture Contract](../docs/architecture/architecture-contract.md).
- Which repo owns what: one repo owns everything, so `owns` is not set; the area table is [`AGENTS.md` → Before you change…](../AGENTS.md#before-you-change).
- Costly or risky areas: the retained foundation stack, pipeline IAM and the IAM security boundary ([`infra/CLAUDE.md`](../infra/CLAUDE.md), [security assessment](../docs/security/assessment-2026-11.md)), mirrored in `protected`.

## Product rules the factory respects

- The product's own agent and contributor rules: [`AGENTS.md`](../AGENTS.md), [`web/CLAUDE.md`](../web/CLAUDE.md), [`infra/CLAUDE.md`](../infra/CLAUDE.md).
- Tightened factory values: none.

## Not mapped yet

Nothing.
