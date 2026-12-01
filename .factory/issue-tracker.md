# Issue tracker

How step runs read tickets for this product. Tickets are GitHub issues on `hualinh1012/personal-storage`.

- Read: `gh issue view <n> -R hualinh1012/personal-storage --json number,title,body,labels,comments`
- List: `gh issue list -R hualinh1012/personal-storage --label <label> --json number,title,labels`

Step runs never comment on tickets, add or remove labels, assign, close or create them: they end a run with `result.json`, and the factory's step worker does that through the tracker adapter.

People and interactive sessions (the product's own skills) use [`docs/agents/issue-tracker.md`](../docs/agents/issue-tracker.md).
