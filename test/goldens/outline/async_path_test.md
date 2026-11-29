## async_path_test (Record-Triggered Flow, Active)

```text
Trigger: Account · After save · Create
Entry conditions: 1 filter
Immediate path:
  1. main update — Update records: {!$Record} · 1 field
AsyncAfterCommit:
  2. async update — Update records: {!$Record} · 1 field
```
