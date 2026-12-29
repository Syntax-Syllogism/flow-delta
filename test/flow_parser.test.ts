import { test } from "node:test";
import assert from "node:assert/strict";
import { FlowParser } from "../src/parser/flow_parser.ts";

const STEP_FLOW_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Flow xmlns="http://soap.sforce.com/2006/04/metadata">
  <start>
    <locationX>0</locationX>
    <locationY>0</locationY>
    <connector>
      <targetReference>myStep</targetReference>
    </connector>
  </start>
  <steps>
    <name>myStep</name>
    <label>My Step</label>
    <locationX>100</locationX>
    <locationY>100</locationY>
    <connectors>
      <targetReference>Step_Target_A</targetReference>
    </connectors>
    <connectors>
      <targetReference>Step_Target_B</targetReference>
    </connectors>
  </steps>
  <screens>
    <name>Step_Target_A</name>
    <label>Target A</label>
    <locationX>200</locationX>
    <locationY>100</locationY>
  </screens>
  <screens>
    <name>Step_Target_B</name>
    <label>Target B</label>
    <locationX>200</locationX>
    <locationY>200</locationY>
  </screens>
</Flow>
`;

test("step nodes emit a transition for each connector", async () => {
  const parsed = await new FlowParser(STEP_FLOW_XML).generateFlowDefinition();
  assert.deepEqual(parsed.transitions, [
    {
      from: "FLOW_START",
      to: "myStep",
      fault: false,
      label: undefined,
    },
    {
      from: "myStep",
      to: "Step_Target_A",
      fault: false,
      label: undefined,
    },
    {
      from: "myStep",
      to: "Step_Target_B",
      fault: false,
      label: undefined,
    },
  ]);
});
