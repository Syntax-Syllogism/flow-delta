## fault_path (Record-Triggered Flow, Draft)

```text
Trigger: Account · Before save · Create/Update
1. Get Children — Get records: Contact · all records · 1 filter
2. Jawnify — Update records: {!$Record} · 1 field
3. Includes Jawn — Decision: 1 outcome + default
  If Yes ($Record.Name Contains "\"Jawn\""):
    End
  Otherwise (No):
    4. Jawn that Jawn — Assignment: $Record.Name = AddJawnToName, $Record.Description Add AddJawnToName
```
