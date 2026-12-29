import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FlowDiff } from "../diff/diff-model.ts";
import type { PageDiff } from "../flexipage/diff-page.ts";

export const DEFAULT_MARKER = "<!-- FlowDelta:report -->";
export const FLEXIPAGE_MARKER = "<!-- FlexiPageDelta:report -->";

const flowSummaryKeys = [
  "addedNodes",
  "removedNodes",
  "modifiedNodes",
  "addedEdges",
  "removedEdges",
  "changedFlowAttributes",
  "addedResources",
  "removedResources",
  "modifiedResources",
] as const satisfies readonly (keyof FlowDiff["summary"])[];

const optionalFlowSummaryKeys = [
  "addedResources",
  "removedResources",
  "modifiedResources",
] as const satisfies readonly (keyof FlowDiff["summary"])[];

const pageSummaryKeys = [
  "addedComponents",
  "removedComponents",
  "modifiedComponents",
  "addedRegions",
  "removedRegions",
  "modifiedRegions",
  "changedPageAttributes",
] as const satisfies readonly (keyof PageDiff["summary"])[];

interface DiffLinks {
  artifactUrl: string;
  prArtifactUrl?: string;
}

interface CommentOptions {
  marker?: string;
  commitSha?: string;
  downloadUrl?: string;
}

export interface FlowResult extends DiffLinks {
  flowName: string;
  summary: Pick<FlowDiff["summary"], (typeof flowSummaryKeys)[number]>;
  flowChanges?: FlowDiff["flowChanges"];
}

export interface FlexiPageResult extends DiffLinks {
  pageName: string;
  summary: Pick<PageDiff["summary"], (typeof pageSummaryKeys)[number]>;
  pageChanges?: PageDiff["pageChanges"];
}

export const REQUEST_TIMEOUT_MS = 30_000;

/** Every reporter HTTP request goes through this, so a stalled connection cannot hang a CI step. */
export function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit = {}): Promise<Response> {
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

export interface ReportNote {
  id: number;
  body: string;
  author?: {
    id?: number;
    username?: string;
  };
}

export function buildComment(results: FlowResult[], opts: CommentOptions = {}): string {
  return buildProductComment(
    results,
    {
      marker: DEFAULT_MARKER,
      heading: (count) => `## 🔍 FlowDelta — ${count} ${pluralize(count, "flow")} changed`,
      empty: "_No Flow changes in this MR._",
      columns: "| Flow | Nodes (+/-/~) | Edges (+/-) | Flow Attributes (+/-/~) | Resources (+/-/~) | Diff |",
      separator: "| --- | ---: | ---: | ---: | ---: | --- |",
      sortName: (result) => result.flowName,
      row: (result) => {
        return `| ${escapeTableCell(result.flowName)} | +${result.summary.addedNodes} / −${result.summary.removedNodes} / ~${result.summary.modifiedNodes} | +${result.summary.addedEdges} / −${result.summary.removedEdges} | +0 / −0 / ~${result.summary.changedFlowAttributes} | +${result.summary.addedResources} / −${result.summary.removedResources} / ~${result.summary.modifiedResources} | ${diffLinks(result)} |`;
      },
    },
    opts,
  );
}

export function readResults(inputDir: string): Array<Omit<FlowResult, keyof DiffLinks> & { stem: string }> {
  return readReportDiffs(inputDir, "flowName", flowSummaryKeys, "FlowDelta", optionalFlowSummaryKeys)
    .map(({ diff, stem }) => ({
      flowName: diff.flowName,
      summary: {
        ...diff.summary,
        addedResources: diff.summary.addedResources ?? 0,
        removedResources: diff.summary.removedResources ?? 0,
        modifiedResources: diff.summary.modifiedResources ?? 0,
      },
      flowChanges: diff.flowChanges as FlowDiff["flowChanges"],
      stem,
    }))
    .filter(({ summary }) => !isZeroSummary(summary));
}

function readReportDiffs<Name extends string, Key extends string>(
  inputDir: string,
  nameKey: Name,
  summaryKeys: readonly Key[],
  product: string,
  optionalSummaryKeys: readonly Key[] = [],
) {
  const suffix = ".diff.json";
  return readdirSync(inputDir)
    .filter((file) => file.endsWith(suffix))
    .flatMap((file) => {
      const path = join(inputDir, file);
      const source = readFileSync(path, "utf8");
      let diff: unknown;
      try {
        diff = JSON.parse(source);
      } catch {
        console.warn(`Skipping ${path}: invalid JSON.`);
        return [];
      }
      if (!isReportDiff(diff, nameKey, summaryKeys, optionalSummaryKeys)) {
        console.warn(`Skipping ${path}: expected a ${product} diff document.`);
        return [];
      }
      return [{ diff, stem: file.slice(0, -suffix.length) }];
    });
}

function isReportDiff<Name extends string, Key extends string>(
  diff: unknown,
  nameKey: Name,
  summaryKeys: readonly Key[],
  optionalSummaryKeys: readonly Key[] = [],
): diff is Record<string, unknown> & Record<Name, string> & { summary: Record<Key, number> } {
  if (!isRecord(diff) || typeof diff[nameKey] !== "string" || !isRecord(diff.summary)) return false;
  const summary = diff.summary;
  const optional = new Set<string>(optionalSummaryKeys);
  return summaryKeys.every((key) => {
    if (!(key in summary) && optional.has(key)) return true;
    const count = summary[key];
    return typeof count === "number" && Number.isInteger(count) && count >= 0;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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

export function isZeroSummary<T extends FlowResult["summary"]>(summary: T): boolean {
  return flowSummaryKeys.every((key) => (summary[key] ?? 0) === 0);
}

export interface ReporterProduct<T extends { stem: string }> {
  bin: string;
  inputDir: string;
  inputDirEnv: readonly string[];
  marker: string;
  artifactLabel: string;
  readResults: (inputDir: string) => T[];
  buildComment: (results: (T & DiffLinks)[], options: CommentOptions) => string;
}

export const flowReporter = {
  bin: "flow-delta",
  inputDir: "./flow-delta-out",
  inputDirEnv: ["FLOW_DELTA_OUT_DIR", "FLOW_LENS_OUT_DIR"],
  marker: DEFAULT_MARKER,
  artifactLabel: "FlowDelta",
  readResults,
  buildComment,
} satisfies ReporterProduct<ReturnType<typeof readResults>[number]>;

export const flexiPageReporter = {
  bin: "flexipage-delta",
  inputDir: "./flexipage-delta-out",
  inputDirEnv: ["FLEXIPAGE_DELTA_OUT_DIR"],
  marker: FLEXIPAGE_MARKER,
  artifactLabel: "FlexiPageDelta",
  readResults: readFlexiPageResults,
  buildComment: buildFlexiPageComment,
} satisfies ReporterProduct<FlexiPageResultWithStem>;

export function resolveInputDir(
  product: Pick<ReporterProduct<{ stem: string }>, "inputDir" | "inputDirEnv">,
  input?: string,
  env = process.env,
): string {
  return input ?? product.inputDirEnv.map((key) => env[key]).find((value) => value !== undefined) ?? product.inputDir;
}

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
  opts: CommentOptions = {},
): string {
  const sorted = [...results].sort((left, right) =>
    vocabulary.sortName(left).localeCompare(vocabulary.sortName(right)),
  );
  const lines = [opts.marker ?? vocabulary.marker, "", vocabulary.heading(sorted.length), ""];
  if (sorted.length === 0) lines.push(vocabulary.empty);
  else lines.push(vocabulary.columns, vocabulary.separator, ...sorted.map(vocabulary.row));
  if (opts.commitSha) lines.push("", `Commit: \`${opts.commitSha.slice(0, 7)}\``);
  if (opts.downloadUrl)
    lines.push("", `Can't open a diff? [Download the renders from the workflow run](${opts.downloadUrl}).`);
  return lines.join("\n");
}

export function isZeroPageSummary(summary: FlexiPageResult["summary"]): boolean {
  return pageSummaryKeys.every((key) => summary[key] === 0);
}

export function readFlexiPageResults(inputDir: string): FlexiPageResultWithStem[] {
  return readReportDiffs(inputDir, "pageName", pageSummaryKeys, "FlexiPageDelta")
    .filter(({ diff }) => !isZeroPageSummary(diff.summary))
    .map(({ diff, stem }) => ({
      pageName: diff.pageName,
      summary: diff.summary,
      pageChanges: diff.pageChanges as PageDiff["pageChanges"],
      stem,
    }));
}

export interface FlexiPageResultWithStem extends Omit<FlexiPageResult, keyof DiffLinks> {
  stem: string;
}

export function buildFlexiPageComment(results: FlexiPageResult[], opts: CommentOptions = {}): string {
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
        return `| ${escapeTableCell(result.pageName)} | +${result.summary.addedComponents} / −${result.summary.removedComponents} / ~${result.summary.modifiedComponents} | +${result.summary.addedRegions} / −${result.summary.removedRegions} / ~${result.summary.modifiedRegions} | +0 / −0 / ~${result.summary.changedPageAttributes} | ${diffLinks(result)} |`;
      },
    },
    opts,
  );
}

function diffLinks({ artifactUrl, prArtifactUrl }: DiffLinks): string {
  const view = `[View](${artifactUrl})`;
  return prArtifactUrl ? `${view} · [PR artifact](${prArtifactUrl})` : view;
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
