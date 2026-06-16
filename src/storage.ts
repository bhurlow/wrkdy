import { readdir, mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Update {
  client: string;
  date: string;
  hours: number;
  notes: string;
  file: string;
}

export interface DraftUpdate {
  client: string;
  date: string;
  hours: number;
  notes: string;
}

export function getUpdatesDir(): string {
  if (process.env.WRKDY_DIR) return process.env.WRKDY_DIR;
  return join(homedir(), ".wrkdy", "updates");
}

export async function ensureUpdatesDir(): Promise<string> {
  const dir = getUpdatesDir();
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  return dir;
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "client";
}

export function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00");
  return !Number.isNaN(d.getTime());
}

function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } | null {
  if (!raw.startsWith("---\n") && !raw.startsWith("---\r\n")) return null;
  const rest = raw.replace(/^---\r?\n/, "");
  const end = rest.indexOf("\n---");
  if (end === -1) return null;
  const header = rest.slice(0, end);
  const body = rest.slice(end).replace(/^\n---\r?\n?/, "");
  const meta: Record<string, string> = {};
  for (const line of header.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    let v = m[2]!.trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
      v = v.slice(1, -1).replace(/\\(["\\])/g, "$1");
    } else if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) {
      v = v.slice(1, -1);
    }
    meta[m[1]!] = v;
  }
  return { meta, body: body.trimStart() };
}

export async function writeUpdate(draft: DraftUpdate): Promise<string> {
  const dir = await ensureUpdatesDir();
  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const filename = `${draft.date}-${stamp}-${slugify(draft.client)}.md`;
  const path = join(dir, filename);
  const escapedClient = draft.client.replace(/"/g, '\\"');
  const content =
    `---\n` +
    `client: "${escapedClient}"\n` +
    `date: ${draft.date}\n` +
    `hours: ${draft.hours}\n` +
    `---\n\n` +
    draft.notes.trimEnd() +
    `\n`;
  await writeFile(path, content, "utf8");
  return path;
}

export async function listUpdates(): Promise<Update[]> {
  const dir = await ensureUpdatesDir();
  const entries = await readdir(dir);
  const out: Update[] = [];
  for (const name of entries) {
    if (!name.endsWith(".md")) continue;
    const path = join(dir, name);
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch {
      continue;
    }
    const parsed = parseFrontmatter(raw);
    if (!parsed) continue;
    const { meta, body } = parsed;
    const hours = Number.parseFloat(meta.hours ?? "");
    if (!meta.client || !meta.date || Number.isNaN(hours)) continue;
    out.push({
      client: meta.client,
      date: meta.date,
      hours,
      notes: body.trim(),
      file: name,
    });
  }
  return out;
}

export async function listClients(): Promise<string[]> {
  const updates = await listUpdates();
  const set = new Set<string>();
  for (const u of updates) set.add(u.client);
  return [...set].sort((a, b) => a.localeCompare(b));
}

export interface ClientTotal {
  client: string;
  hours: number;
  entries: number;
}

export async function auditMonth(year: number, month: number): Promise<ClientTotal[]> {
  const updates = await listUpdates();
  const prefix = `${year}-${month.toString().padStart(2, "0")}-`;
  const byClient = new Map<string, ClientTotal>();
  for (const u of updates) {
    if (!u.date.startsWith(prefix)) continue;
    const t = byClient.get(u.client) ?? { client: u.client, hours: 0, entries: 0 };
    t.hours += u.hours;
    t.entries += 1;
    byClient.set(u.client, t);
  }
  return [...byClient.values()].sort((a, b) => b.hours - a.hours);
}
