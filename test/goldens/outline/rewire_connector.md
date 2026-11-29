## rewire_connector (Record-Triggered Flow, Draft)

```text
Trigger: Account · Before save · Create/Update
1. Jawnify — Update records: {!$Record} · 1 field
2. Includes Jawn — Decision: 1 outcome + default
  If Yes ($Record.Name Contains "\"Jawn\""):
    End
  Otherwise (No):
    3. Get Children — Get records: Contact · all records · 1 filter
    4. Jawn that Jawn — Assignment: $Record.Name = AddJawnToName, $Record.Description Add AddJawnToName
```
