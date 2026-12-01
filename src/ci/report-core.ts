import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FlowDiff } from "../diff/diff-model.ts";
import type { PageDiff } from "../flexipage/diff-page.ts";

export const DEFAULT_MARKER = "<!-- FlowDelta:report -->";
export const FLEXIPAGE_MARKER = "<!-- FlexiPageDelta:report -->";

export interface FlowResult {
  flowName: string;
  summary: Pick<
    FlowDiff["summary"],
    "addedNodes" | "removedNodes" | "modifiedNodes" | "addedEdges" | "removedEdges" | "changedFlowAttributes"
  >;
  flowChanges?: FlowDiff["flowChanges"];
  artifactUrl: string;
}

export interface FlexiPageResult {
  pageName: string;
  summary: Pick<
    PageDiff["summary"],
    | "addedComponents"
    | "removedComponents"
    | "modifiedComponents"
    | "addedRegions"
    | "removedRegions"
    | "modifiedRegions"
    | "changedPageAttributes"
  >;
  pageChanges?: PageDiff["pageChanges"];
  artifactUrl: string;
}

export interface ReportNote {
  id: number;
  body: string;
  author?: {
    id?: number;
    username?: string;
  };
}

export function buildComment(results: FlowResult[], opts: { marker?: string; commitSha?: string } = {}): string {
  return buildProductComment(
    results,
    {
      marker: DEFAULT_MARKER,
      heading: (count) => `## 🔍 FlowDelta — ${count} ${pluralize(count, "flow")} changed`,
      empty: "_No Flow changes in this MR._",
      columns: "| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Diff |",
      separator: "| --- | ---: | ---: | ---: | --- |",
      sortName: (result) => result.flowName,
      row: (result) => {
        return `| ${escapeTableCell(result.flowName)} | +${result.summary.addedNodes} / −${result.summary.removedNodes} / ~${result.summary.modifiedNodes} | +${result.summary.addedEdges} / −${result.summary.removedEdges} | +0 / −0 / ~${result.summary.changedFlowAttributes} | [View](${result.artifactUrl}) |`;
      },
    },
    opts,
  );
}

export function readResults(inputDir: string): Array<{
  flowName: string;
  summary: FlowDiff["summary"];
  flowChanges?: FlowDiff["flowChanges"];
  stem: string;
}> {
  return readdirSync(inputDir)
    .filter((file) => file.endsWith(".diff.json"))
    .map((file) => {
      const diff = JSON.parse(readFileSync(join(inputDir, file), "utf8")) as FlowDiff;
      if (isZeroSummary(diff.summary)) {
        return null;
      }

      return {
        flowName: diff.flowName,
        summary: diff.summary,
        flowChanges: diff.flowChanges,
        stem: file.slice(0, -".diff.json".length),
      };
    })
    .filter((value): value is NonNullable<typeof value> => value !== null);
}

export function loadArtifactUrls(path?: string): Record<string, string> {
  if (!path || !existsSync(path)) {
    return {};
  }
  const raw = readFileSync(path, "utf8").trim();
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && (entry[1].startsWith("https://") || entry[1].startsWith("http://")),
      ),
    );
  } catch {
    return {};
  }
}

export function resolveArtifactUrl(stem: string, urls: Record<string, string>, fallback: string): string {
  return urls[`${stem}.html`] ?? fallback;
}

export function isZeroSummary(summary: FlowDiff["summary"]): boolean {
  return (
    summary.addedNodes === 0 &&
    summary.removedNodes === 0 &&
    summary.modifiedNodes === 0 &&
    summary.addedEdges === 0 &&
    summary.removedEdges === 0 &&
    summary.changedFlowAttributes === 0
  );
}

export interface ReporterProduct<T extends { stem: string }> {
  bin: string;
  inputDir: string;
  marker: string;
  readResults: (inputDir: string) => T[];
  buildComment: (results: (T & { artifactUrl: string })[], options: { marker?: string; commitSha?: string }) => string;
}

export const flowReporter = {
  bin: "flow-delta",
  inputDir: "./flow-delta-out",
  marker: DEFAULT_MARKER,
  readResults,
  buildComment,
} satisfies ReporterProduct<ReturnType<typeof readResults>[number]>;

export const flexiPageReporter = {
  bin: "flexipage-delta",
  inputDir: "./flexipage-delta-out",
  marker: FLEXIPAGE_MARKER,
  readResults: readFlexiPageResults,
  buildComment: buildFlexiPageComment,
} satisfies ReporterProduct<FlexiPageResultWithStem>;

export interface CommentVocabulary<T> {
  marker: string;
  heading: (count: number) => string;
  empty: string;
  columns: string;
  separator: string;
  sortName: (result: T) => string;
  row: (result: T) => string;
}

export function buildProductComment<T>(
  results: T[],
  vocabulary: CommentVocabulary<T>,
  opts: { marker?: string; commitSha?: string } = {},
): string {
  const sorted = [...results].sort((left, right) =>
    vocabulary.sortName(left).localeCompare(vocabulary.sortName(right)),
  );
  const lines = [opts.marker ?? vocabulary.marker, "", vocabulary.heading(sorted.length), ""];
  if (sorted.length === 0) lines.push(vocabulary.empty);
  else lines.push(vocabulary.columns, vocabulary.separator, ...sorted.map(vocabulary.row));
  if (opts.commitSha) lines.push("", `Commit: \`${opts.commitSha.slice(0, 7)}\``);
  return lines.join("\n");
}

export function isZeroPageSummary(summary: FlexiPageResult["summary"]): boolean {
  return (
    summary.addedComponents === 0 &&
    summary.removedComponents === 0 &&
    summary.modifiedComponents === 0 &&
    summary.addedRegions === 0 &&
    summary.removedRegions === 0 &&
    summary.modifiedRegions === 0 &&
    summary.changedPageAttributes === 0
  );
}

export function readFlexiPageResults(inputDir: string): FlexiPageResultWithStem[] {
  return readdirSync(inputDir)
    .filter((file) => file.endsWith(".diff.json"))
    .map((file) => {
      const diff = JSON.parse(readFileSync(join(inputDir, file), "utf8")) as PageDiff;
      if (isZeroPageSummary(diff.summary)) return null;
      return {
        pageName: diff.pageName,
        summary: diff.summary,
        pageChanges: diff.pageChanges,
        stem: file.slice(0, -".diff.json".length),
      };
    })
    .filter((value): value is NonNullable<typeof value> => value !== null);
}

export interface FlexiPageResultWithStem extends Omit<FlexiPageResult, "artifactUrl"> {
  stem: string;
}

export function buildFlexiPageComment(
  results: FlexiPageResult[],
  opts: { marker?: string; commitSha?: string } = {},
): string {
  return buildProductComment(
    results,
    {
      marker: FLEXIPAGE_MARKER,
      heading: (count) => `## 🔍 FlexiPageDelta — ${count} ${pluralize(count, "page")} changed`,
      empty: "_No FlexiPage changes in this MR._",
      columns: "| Page | Components (+/–/~) | Regions (+/–/~) | Page Attributes (+/-/~) | Diff |",
      separator: "| --- | ---: | ---: | ---: | --- |",
      sortName: (result) => result.pageName,
      row: (result) => {
        return `| ${escapeTableCell(result.pageName)} | +${result.summary.addedComponents} / −${result.summary.removedComponents} / ~${result.summary.modifiedComponents} | +${result.summary.addedRegions} / −${result.summary.removedRegions} / ~${result.summary.modifiedRegions} | +0 / −0 / ~${result.summary.changedPageAttributes} | [View](${result.artifactUrl}) |`;
      },
    },
    opts,
  );
}

export function findStickyNote(notes: ReportNote[], marker: string, authorId?: number): ReportNote | undefined {
  return notes.find((note) => note.body.includes(marker) && (authorId === undefined || note.author?.id === authorId));
}

export function normalizePath(value: string): string {
  return value
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

export function escapeTableCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("`", "\\`").replace(/\r?\n/g, "<br>");
}

function pluralize(count: number, singular: string): string {
  return count === 1 ? singular : `${singular}s`;
}
