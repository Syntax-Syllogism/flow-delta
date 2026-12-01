## Complete Connectors

```text
Trigger: Start
Immediate path:
  1. Wait — Wait: 1 event
    When Data ready:
      2. Handler A — Assignment: 0 assignments
      3. Finish A — Assignment: 0 assignments
    Otherwise:
      4. Stage — Orchestrated Stage
        On success:
          5. Create — Create records: Account
            On success:
              6. Get — Get records: Account · all records
                On success:
                  → go to Finish A (#3)
                On error:
                  → go to Handler A (#2)
            On error:
              → go to Handler A (#2)
        On error:
          → go to Handler A (#2)
AsyncAfterCommit:
  → go to Wait (#1)
AsyncAfterCommit:
  → go to Wait (#1)
Unreachable elements:
  7. Finish B — Assignment: 0 assignments
  8. Handler B — Assignment: 0 assignments
```
