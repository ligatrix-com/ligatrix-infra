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

/** One parsed nginx directive; `block` holds the directives inside braces. */
export interface NginxDirective {
  name: string;
  args: string[];
  block: NginxDirective[] | null;
  file: string;
  line: number;
}

/** A server or location, with the headers that apply to it after nginx's inheritance rule. */
export interface NginxContext {
  kind: "server" | "location";
  server: string;
  path: string | null;
  file: string;
  line: number;
  /** Lower-case header name to the add_header that sets it. */
  headers: Map<string, { name: string; value: string; always: boolean; file: string; line: number }>;
  /** The limit_req directives that apply. */
  limitReq: NginxDirective[];
  block: NginxDirective[];
}

/** An env-file entry: its value and the 1-based line it was read from. */
export interface EnvEntry {
  value: string;
  line: number;
}

/** What the checks read, as loadStack returns it. */
export interface Stack {
  root: string;
  doc: unknown;
  vars: Map<string, EnvEntry>;
  dockerfiles: { path: string; text: string }[];
  nginx: { service: string; mounts: [string, string][]; entry: string | null } | null;
  /** The files a commit would carry: from git when the folder is a repository, else a walk. */
  files: { files: string[]; source: "git" | "walk" };
}

export const REQUIRED_HEADERS: { name: string; test(value: string): string | null | undefined }[];

export function checkStack(dir: string, options?: { live?: boolean; now?: number }): CheckResult;
export function loadStack(dir: string): Stack;
export function checkServices(doc: unknown, options?: { file?: string }): Group;
export function checkImages(doc: unknown, options?: { file?: string; vars?: Map<string, EnvEntry>; dockerfiles?: { path: string; text: string }[] }): Group;
export function isRootUser(user: unknown): boolean;
export function checkHeaders(directives: NginxDirective[]): Group;
export function checkNginxSettings(directives: NginxDirective[]): Group;
export function checkSecrets(root: string, files: string[]): Group;
export function checkBackups(doc: unknown, options?: { root?: string; file?: string; vars?: Map<string, EnvEntry>; live?: boolean; now?: number }): Group;
export function lineOf(mapping: object, key: string): number | undefined;
export function parseNginx(text: string, file?: string): NginxDirective[];
export function loadNginx(entry: string, options?: { mounts?: [string, string][]; root?: string }): { directives: NginxDirective[]; files: string[] };
export function contexts(directives: NginxDirective[]): NginxContext[];
export function parseEnvFile(text: string): Map<string, EnvEntry>;
export function interpolate(text: string, vars?: Map<string, EnvEntry | string>): string;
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
