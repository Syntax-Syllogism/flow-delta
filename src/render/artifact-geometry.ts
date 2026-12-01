import type { LayoutEdgeGeometry, LayoutNodeGeometry, LayoutPoint, LayoutSection } from "./layout.ts";

export interface Bounds extends LayoutPoint {
  width: number;
  height: number;
}

function edgePoints(sections: LayoutSection[]): LayoutPoint[] {
  return sections.flatMap((section, index) => [
    ...(index === 0 ? [section.startPoint] : []),
    ...(section.bendPoints ?? []),
    section.endPoint,
  ]);
}

export function edgePath(sections: LayoutSection[]): string {
  return edgePoints(sections)
    .map(({ x, y }, index) => `${index === 0 ? "M" : "L"} ${x} ${y}`)
    .join(" ");
}

export function measureVisibleBounds(nodes: LayoutNodeGeometry[], edges: LayoutEdgeGeometry[]): Bounds | null {
  const points = [
    ...nodes.flatMap(({ x, y, width, height }) => [
      { x, y },
      { x: x + width, y: y + height },
    ]),
    ...edges.flatMap(({ sections }) => edgePoints(sections)),
  ];
  if (!points.length) return null;
  let { x: minX, y: minY } = points[0];
  let maxX = minX;
  let maxY = minY;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: minX - 20, y: minY - 20, width: maxX - minX + 40, height: maxY - minY + 40 };
}

export function fitViewBoxRect(bounds: Bounds): Bounds {
  const width = Math.max(bounds.width, 720);
  const height = Math.max(bounds.height, 540);
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    x: round(bounds.x + (bounds.width - width) / 2),
    y: round(bounds.y + (bounds.height - height) / 2),
    width: round(width),
    height: round(height),
  };
}
