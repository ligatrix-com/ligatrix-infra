export interface Problem {
  /** file:line the problem was found at */
  where: string;
  message: string;
}

export interface Item {
  ok: boolean;
  text: string;
  problems: Problem[];
}

export interface Group {
  id: "services" | "headers" | "nginx" | "images" | "secrets" | "backups";
  title: string;
  /** individual assertions made in this group */
  checks: number;
  items: Item[];
  facts?: Record<string, unknown>;
}

export interface CheckResult {
  root: string;
  ok: boolean;
  groups: Group[];
  totals: { checks: number; items: number; problems: number };
  filesFrom: "git" | "walk";
}

export interface BackupPlan {
  service: string;
  backupAt: string;
  keep: number;
  dir: string;
  volume: string | null;
  prefix: string;
  runs: { at: string; file: string }[];
  covers: string;
  dryRun: string[];
  restore: string;
}

export function checkStack(dir: string, options?: { live?: boolean; now?: number }): CheckResult;
export function backupPlan(dir: string, options?: { now?: number | Date; runs?: number }): BackupPlan;
export function formatCheck(result: CheckResult): string[];
export function formatPlan(plan: BackupPlan): string[];
export function parseYaml(text: string): unknown;
export function parseImage(reference: string): { name: string; tag: string | null; digest: string | null };
export function pinProblems(reference: string, options?: { builtHere?: boolean }): string[];
export function nextWait(atSeconds: number, epoch: number): number;
export function parseAt(text: string): number | null;
export class PlanError extends Error {}
export class YamlError extends Error {
  line: number;
}
export class NginxError extends Error {
  file: string;
  line: number;
}
