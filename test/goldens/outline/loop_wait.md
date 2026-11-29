## Process Accounts (Autolaunched Flow, Active)

```text
Trigger: Autolaunched flow
1. Loop Accounts — Loop: Each in {!Accounts}
  For each item in Accounts:
    2. Assign Name — Assignment: CurrentAccount.Name = "Reviewed"
    → go to Loop Accounts (#1)
  After last item:
    3. Wait for Approval — Wait: 2 events
      When Approved:
        4. Save Approval — Assignment: 0 assignments
        5. Finish — Assignment: 0 assignments
      When Expired:
        → go to Finish (#5)
      Otherwise (No approval needed):
        → go to Finish (#5)
      On error:
        6. Log Error — Action: apex · LogError
Unreachable elements:
  7. Unused — Assignment: 0 assignments
```
