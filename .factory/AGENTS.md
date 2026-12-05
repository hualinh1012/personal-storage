# personal-storage: the factory's map

How the factory finds its way around Family Drive. Each entry is a link to the product's own doc plus at most one line; the product's docs are the source of truth, and this map only points at them. This is a single-repo product: the code is in this repo (`path: .` in `repos.yaml`).

## Source of truth

The product's docs win on product facts. Product rules stricter than the factory's apply; looser ones are ignored, and runs say so. The factory's hard rules always hold.

## Git flow

- Branching and release doc: [AGENTS.md, "Branches"](../AGENTS.md#architecture-in-brief). In `repos.yaml`: `branch` `develop`, `release_branch` `main` (a person merges develop into main with a merge commit).
- Branch names, commit messages, PR rules the product requires: the [Architecture Contract checklist](../docs/architecture/architecture-contract.md#3-conformance-checklist-every-pr) goes in every PR description; commits follow Conventional Commits (`feat:`, `fix:`, `docs:`, as in the history).

## Workflows

- PR checks: [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), mirrored in the repo's `commands`.
- Release and deploy: [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml), run only by hand ([ADR 0017](../docs/adr/0017-github-actions-starts-codepipeline-with-oidc.md), [ADR 0021](../docs/adr/0021-deploys-run-only-by-hand.md)); operating it in [docs/deployment.md](../docs/deployment.md). Mirrored in `deploy.verify`.
- Review and approval rules: [Architecture Contract, parties, roles and waivers](../docs/architecture/architecture-contract.md#1-parties-and-roles).

## Docs

- Specs, ADRs, glossary, conventions: specs are GitHub issues; [ADRs](../docs/adr/), [GLOSSARY.md](../GLOSSARY.md), [feature docs](../docs/features/), [conventions](../AGENTS.md#conventions) and [doc rules](../AGENTS.md#docs).
- Product brief, baseline, target, roadmap: [brief](../docs/product/brief/), [roadmap](../docs/product/roadmap/), [baseline](../docs/architecture/baseline/), [target](../docs/architecture/target/).

## Architecture

- Architecture docs: [system-design.md](../docs/architecture/system-design.md), [architecture-definition.md](../docs/architecture/architecture-definition.md), [architecture-requirements.md](../docs/architecture/architecture-requirements.md).
- Which repo owns what: one repo owns everything; areas and what to read first are in [AGENTS.md, "Before you change…"](../AGENTS.md#before-you-change).
- Costly or risky areas: [infra/CLAUDE.md](../infra/CLAUDE.md), [Architecture Contract §2](../docs/architecture/architecture-contract.md#2-what-every-change-must-respect), [security assessment](../docs/security/assessment-2026-11.md); pipeline IAM (`ci/iam/**`) is in `protected`.

## Product rules the factory respects

- The product's own agent and contributor rules: [AGENTS.md](../AGENTS.md), [web/CLAUDE.md](../web/CLAUDE.md), [infra/CLAUDE.md](../infra/CLAUDE.md), [Architecture Contract](../docs/architecture/architecture-contract.md).
- Tightened factory values: none.
- Product files the factory overrides: [docs/agents/issue-tracker.md](../docs/agents/issue-tracker.md) says step runs comment on issues; step runs never comment, label, create or close tickets, and end with `result.json` ([.factory/issue-tracker.md](issue-tracker.md)).

## Not mapped yet

Nothing.
