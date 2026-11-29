## TA | Case | InsertAuroraTag (Autolaunched Flow, Active)

```text
Trigger: Autolaunched flow
1. Get Aurora Tag Definition — Get records: Tag_Definition__c · first record · 2 filters
2. Was Tag_Definition__c found? — Decision: 1 outcome + default
  If No (Get_Aurora_Tag_Definition IsNull true):
    3. Add "No Tag Definition Found" Error — Action: apex · TriggerActionFlowAddError
  Otherwise (Yes):
    4. Populate Tag — Assignment: tagToInsert.Case__c = record.Id, tagToInsert.Record_Id__c = record.Id, tagToInsert.Tag_Definition__c = Get_Aurora_Tag_Definition.Id
    5. Insert Tag — Create records: {!tagToInsert}
      On error:
        6. Add "Issue Inserting Tag Record" Error — Action: apex · TriggerActionFlowAddError
```
