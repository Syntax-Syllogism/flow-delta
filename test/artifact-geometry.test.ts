import assert from "node:assert/strict";
import { test } from "node:test";
import { measureVisibleBounds } from "../src/render/artifact-geometry.ts";
import type { LayoutEdgeGeometry, LayoutNodeGeometry } from "../src/render/layout.ts";

test("measureVisibleBounds returns null when there are no nodes or edges", () => {
  assert.equal(measureVisibleBounds([], []), null);
});

test("measureVisibleBounds returns null when an edge has no sections", () => {
  const edges: LayoutEdgeGeometry[] = [{ id: "empty-edge", sections: [] }];
  assert.equal(measureVisibleBounds([], edges), null);
});

test("measureVisibleBounds pads a single node with 20 units on every side", () => {
  const nodes: LayoutNodeGeometry[] = [{ id: "task", x: 100, y: 50, width: 120, height: 80 }];
  assert.deepStrictEqual(measureVisibleBounds(nodes, []), {
    x: 80,
    y: 30,
    width: 160,
    height: 120,
  });
});

test("measureVisibleBounds spans the outer corners of multiple nodes", () => {
  const nodes: LayoutNodeGeometry[] = [
    { id: "a", x: 100, y: 50, width: 120, height: 80 },
    { id: "b", x: -30, y: 200, width: 50, height: 25 },
  ];
  assert.deepStrictEqual(measureVisibleBounds(nodes, []), {
    x: -50,
    y: 30,
    width: 290,
    height: 215,
  });
});

test("measureVisibleBounds includes edge starts, bends and ends", () => {
  const edges: LayoutEdgeGeometry[] = [
    {
      id: "e1",
      sections: [
        {
          startPoint: { x: 10, y: 20 },
          bendPoints: [
            { x: 15, y: 90 },
            { x: 40, y: 90 },
          ],
          endPoint: { x: 80, y: 30 },
        },
        {
          startPoint: { x: 80, y: 30 },
          bendPoints: [{ x: -10, y: 100 }],
          endPoint: { x: 100, y: 10 },
        },
      ],
    },
  ];
  assert.deepStrictEqual(measureVisibleBounds([], edges), {
    x: -30,
    y: -10,
    width: 150,
    height: 130,
  });
});

test("measureVisibleBounds treats missing bendPoints as empty", () => {
  const edges: LayoutEdgeGeometry[] = [
    {
      id: "straight",
      sections: [{ startPoint: { x: 0, y: 0 }, endPoint: { x: 40, y: 10 } }],
    },
  ];
  assert.deepStrictEqual(measureVisibleBounds([], edges), {
    x: -20,
    y: -20,
    width: 80,
    height: 50,
  });
});

test("measureVisibleBounds combines nodes and edges", () => {
  const nodes: LayoutNodeGeometry[] = [{ id: "a", x: 100, y: 50, width: 120, height: 80 }];
  const edges: LayoutEdgeGeometry[] = [
    {
      id: "e1",
      sections: [
        {
          startPoint: { x: 220, y: 90 },
          bendPoints: [{ x: 300, y: 90 }],
          endPoint: { x: 300, y: 220 },
        },
      ],
    },
  ];
  assert.deepStrictEqual(measureVisibleBounds(nodes, edges), {
    x: 80,
    y: 30,
    width: 240,
    height: 210,
  });
});
