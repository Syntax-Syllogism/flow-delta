export const FLOW_NODES_HEADER = "Nodes (+/-/~)";
export const FLOW_EDGES_HEADER = "Edges (+/-)";
export const FLOW_ATTRIBUTES_HEADER = "Flow Attributes (+/-/~)";
export const FLOW_RESOURCES_HEADER = "Resources (+/-/~)";
export const FLOW_DIFF_HEADER = "Diff";

export const EXPECTED_MODIFY_RESOURCES = [
  "DueDate",
  "AddedConst",
  "MaxRetries",
  "RemovedVar",
  "ResultVar",
  "YesChoice",
  "BodyTemplate",
  "AccountChoices",
  "ReviewStage",
];

function splitTableRow(line) {
  const trimmed = line.trim();
  const body = trimmed.replace(/^\|/, "").replace(/\|$/, "");
  const cells = [];
  let current = "";
  for (let index = 0; index < body.length; index += 1) {
    const ch = body[index];
    if (ch === "\\" && body[index + 1] === "|") {
      current += "|";
      index += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

export function parseReportTable(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  for (let index = 0; index < lines.length - 1; index += 1) {
    const headerLine = lines[index].trim();
    const separatorLine = lines[index + 1].trim();
    if (!headerLine.startsWith("|") || !separatorLine.startsWith("|")) {
      continue;
    }
    const headers = splitTableRow(headerLine);
    const separator = splitTableRow(separatorLine);
    if (separator.length !== headers.length || !isSeparatorRow(separator)) {
      continue;
    }
    const rows = [];
    for (let rowIndex = index + 2; rowIndex < lines.length; rowIndex += 1) {
      const line = lines[rowIndex].trim();
      if (!line.startsWith("|")) {
        break;
      }
      const rawCells = splitTableRow(line);
      const cells = {};
      headers.forEach((header, colIndex) => {
        cells[header] = rawCells[colIndex] ?? "";
      });
      const diffCell = cells[FLOW_DIFF_HEADER] ?? rawCells.at(-1) ?? "";
      const viewUrl = diffCell.match(/\[View\]\((https:\/\/[^\s)]+)\)/)?.[1];
      const prArtifactUrl = diffCell.match(/\[PR artifact\]\((https:\/\/[^\s)]+)\)/)?.[1];
      rows.push({
        name: rawCells[0] ?? "",
        rawCells,
        cells,
        ...(viewUrl ? { viewUrl } : {}),
        ...(prArtifactUrl ? { prArtifactUrl } : {}),
      });
    }
    return { headers, rows };
  }
  return null;
}

export function parseCounts(cell) {
  if (typeof cell !== "string") {
    return null;
  }
  const match = cell.match(/^\s*\+(\d+)\s*\/\s*[−-](\d+)(?:\s*\/\s*~(\d+))?\s*$/);
  if (!match) {
    return null;
  }
  const counts = {
    added: Number.parseInt(match[1], 10),
    removed: Number.parseInt(match[2], 10),
  };
  if (match[3] !== undefined) {
    counts.modified = Number.parseInt(match[3], 10);
  }
  return counts;
}

export function findReportRowBySuffix(rows, suffix) {
  return rows.find((row) => row.name.endsWith(suffix));
}

function formatCounts(counts) {
  const base = `+${counts.added} / −${counts.removed}`;
  return counts.modified === undefined ? base : `${base} / ~${counts.modified}`;
}

function checkCountColumn(row, column, expected, errors) {
  if (!(column in row.cells)) {
    errors.push(`${row.name}: missing column "${column}"`);
    return;
  }
  const raw = row.cells[column];
  const parsed = parseCounts(raw);
  if (!parsed) {
    errors.push(`${row.name}: could not parse ${column} cell "${raw}"`);
    return;
  }
  if (parsed.added !== expected.added || parsed.removed !== expected.removed || parsed.modified !== expected.modified) {
    errors.push(`${row.name}: ${column} expected ${formatCounts(expected)}, got ${raw}`);
  }
}

export function verifyFlowRowCounts(row, expected) {
  const errors = [];
  checkCountColumn(
    row,
    FLOW_NODES_HEADER,
    { added: expected.addedNodes, removed: expected.removedNodes, modified: expected.modifiedNodes },
    errors,
  );
  checkCountColumn(row, FLOW_EDGES_HEADER, { added: expected.addedEdges, removed: expected.removedEdges }, errors);
  checkCountColumn(
    row,
    FLOW_ATTRIBUTES_HEADER,
    { added: 0, removed: 0, modified: expected.changedFlowAttributes },
    errors,
  );
  checkCountColumn(
    row,
    FLOW_RESOURCES_HEADER,
    { added: expected.addedResources, removed: expected.removedResources, modified: expected.modifiedResources },
    errors,
  );
  return errors;
}

export function isPrArtifactUrl(url, expected) {
  if (typeof url !== "string" || url.length === 0 || !expected) {
    return false;
  }
  try {
    const parsed = new URL(url);
    const expectedOrigin = new URL(expected.origin);
    if (parsed.protocol !== "https:" || expectedOrigin.protocol !== "https:") {
      return false;
    }
    if (parsed.origin !== expectedOrigin.origin) {
      return false;
    }
    const repo = String(expected.repo ?? "").replace(/^\/+|\/+$/g, "");
    const pullNumber = String(expected.pullNumber ?? "");
    if (!repo || !/^\d+$/.test(pullNumber)) {
      return false;
    }
    const prefix = `/${repo}/pull/${pullNumber}/artifacts/`;
    return (
      parsed.pathname.startsWith(prefix) &&
      /^\d+$/.test(parsed.pathname.slice(prefix.length)) &&
      parsed.search === "" &&
      parsed.hash === ""
    );
  } catch {
    return false;
  }
}

export function verifyHtmlDiff(html, product) {
  const errors = [];
  if (!html.includes('data-mode="diff"') || !html.includes(`<h1>${product} — `)) {
    errors.push(`Artifact did not contain the expected ${product} HTML diff`);
  }
  return errors;
}

export function verifyModifyFilterLogicArtifact(html) {
  const errors = verifyHtmlDiff(html, "FlowDelta");
  if (!html.includes('class="node modified type-recordLookup"')) {
    errors.push('modify_filter_logic artifact is missing class="node modified type-recordLookup"');
  }
  if (!html.includes('"status":"modified"')) {
    errors.push('modify_filter_logic artifact is missing "status":"modified"');
  }
  return errors;
}

function extractElementById(html, id) {
  const idIndex = html.indexOf(`id="${id}"`);
  if (idIndex === -1) {
    return null;
  }
  const openStart = html.lastIndexOf("<", idIndex);
  if (openStart === -1) {
    return null;
  }
  const tagMatch = html.slice(openStart + 1).match(/^([a-zA-Z0-9-]+)/);
  if (!tagMatch) {
    return null;
  }
  const tagName = tagMatch[1];
  const tagPattern = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "g");
  tagPattern.lastIndex = openStart;
  let depth = 0;
  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    if (match[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(openStart, tagPattern.lastIndex);
      }
    } else if (!match[0].endsWith("/>")) {
      depth += 1;
    }
  }
  return null;
}

export function verifyModifyResourcesArtifact(html) {
  const errors = verifyHtmlDiff(html, "FlowDelta");
  if (!html.includes('id="resources-tab"')) {
    errors.push('modify_resources artifact is missing id="resources-tab"');
  }
  const popoverHtml = extractElementById(html, "resources-popover");
  if (!popoverHtml) {
    errors.push('modify_resources artifact is missing id="resources-popover"');
    return errors;
  }
  if (!html.includes("Resources (9)")) {
    errors.push('modify_resources artifact is missing "Resources (9)"');
  }
  const renderedNames = new Set(
    [...popoverHtml.matchAll(/<span class="resource-name">([^<]+)<\/span>/g)].map((match) => match[1]),
  );
  for (const name of EXPECTED_MODIFY_RESOURCES) {
    if (!renderedNames.has(name)) {
      errors.push(`modify_resources artifact is missing resource "${name}"`);
    }
  }
  return errors;
}

export const FLOW_SMOKE_CHECKS = [
  {
    suffix: "-modify_filter_logic",
    expected: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 1,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 0,
      addedResources: 0,
      removedResources: 0,
      modifiedResources: 0,
    },
    verifyArtifact: verifyModifyFilterLogicArtifact,
  },
  {
    suffix: "-modify_resources",
    expected: {
      addedNodes: 0,
      removedNodes: 0,
      modifiedNodes: 0,
      addedEdges: 0,
      removedEdges: 0,
      changedFlowAttributes: 0,
      addedResources: 1,
      removedResources: 1,
      modifiedResources: 7,
    },
    verifyArtifact: verifyModifyResourcesArtifact,
  },
];
