## multiple_async_paths (Record-Triggered Flow, Active)

```text
Trigger: Account · After save · Create
Entry conditions: 1 filter
Immediate path:
  1. main update — Update records: {!$Record} · 1 field
AsyncAfterCommit:
  2. async update 1 — Update records: {!$Record} · 1 field
AsyncAfterCommit:
  3. async update 2 — Update records: {!$Record} · 1 field
```
