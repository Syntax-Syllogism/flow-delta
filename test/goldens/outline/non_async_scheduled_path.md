## non_async_scheduled_path (Record-Triggered Flow, Active)

```text
Trigger: Account · After save · Create
Entry conditions: 1 filter
Immediate path:
  1. main update — Update records: {!$Record} · 1 field
RecordField:
  2. scheduled update — Update records: {!$Record} · 1 field
```
