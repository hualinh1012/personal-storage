# Issue tracker

Tickets are GitHub issues on `hualinh1012/personal-storage`. Step runs read them with:

- Read: `gh issue view <n> -R hualinh1012/personal-storage --json number,title,body,labels,comments`
- List: `gh issue list -R hualinh1012/personal-storage --label <label> --json number,title,labels`

Step runs never comment on tickets, add or remove labels, close tickets or create them: they end a run with `result.json`, and the factory's step worker does that through the tracker adapter. The labels are mapped in [docs/agents/triage-labels.md](../docs/agents/triage-labels.md) (`agents.labels` in `repos.yaml`).
