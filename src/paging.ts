import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Track } from "./assets.js";
import { demand } from "./line.js";
import { integer } from "./registry.js";
import { clock, createVtt, type Cue } from "./vtt.js";

/**
 * 远郊设备字幕换页分包。
 *
 * 每一页都是一份独立可读的 UTF-8 WebVTT 文档，字节上限按页面实际编码计算。
 * 打包以确认后的原记录为单位：一条字幕在自己的主页中作为 primary 出现一次；
 * 若它的半开时间范围跨过相邻主页之间的换页时刻，就会在随后的续页中作为
 * continuation 完整再出现一次，并由页间凭据把所有出现归到同一原记录键。
 * 单条记录连一页都放不下时不修改文本，而是登记拒绝并标出原件位置，其余页继续生成。
 */

export const PAGE_SCHEMA = "caption-page-package/1";
export const WINDOWS_SCHEMA = "caption-page-windows/1";
export const PAGE_ENCODING = "utf-8";
export const PAGE_LINE_ENDING = "lf";
export const PAGE_HEADER = "WEBVTT\n\n";
export const PAGE_HEADER_BYTES = Buffer.byteLength(PAGE_HEADER, "utf8");
const MAX_LIMIT = 1024 * 1024;
const MAX_WINDOW_TIME = 36_000_000;

export interface TimeWindow {
  id?: string;
  from: number;
  to: number;
}

export interface PageOptions {
  /** 站点提供的每页字节上限，按实际 UTF-8 编码计算。 */
  limit: number;
  /** 只选取与该固定时间范围相交的记录；省略时覆盖整条轨道。 */
  window?: TimeWindow;
  /** 材料允许为不完整前缀（仅排查用）。 */
  partial?: boolean;
}

export type OccurrenceRole = "primary" | "continuation";

export interface PageOccurrence {
  /** 同一原记录在整个包内的稳定身份：轨道摘要 + 编号 + 原件字节区间。 */
  key: string;
  cue: string;
  role: OccurrenceRole;
  /** 原时间（影片相对毫秒），逐字保留，不按页重基。 */
  start: number;
  end: number;
  align: Cue["align"];
  line: number | null;
  /** 已解开实体并 NFC 规范化的确认正文。 */
  rows: string[];
  /** 原文件中的字幕块字节区间，用于回查原件位置。 */
  source: { from: number; to: number };
  /** 原时间行的字节区间。 */
  timing: { from: number; to: number };
  lineNumber: number;
  /** 该出现所在的全局页序号（从 1 开始，按实际换页顺序）。 */
  page: number;
  /** 同一原记录的第几次出现（1 为主页）。 */
  appearance: number;
  /** 本次出现所序列化的字幕块实际字节数。 */
  blockBytes: number;
}

export interface PageSharedEntry {
  key: string;
  cue: string;
  source: { from: number; to: number };
  roles: OccurrenceRole[];
  pages: number[];
}

export interface PageLink {
  /** 页间凭据：连接按换页顺序相邻的两页。 */
  from: number;
  to: number;
  /** 换页时刻（毫秒，下一主页首条记录的开始）。 */
  turn: number;
  prevSha256: string;
  nextSha256: string;
  /** 同时出现在相邻两页中的同一原记录。 */
  shared: PageSharedEntry[];
  /** 对本凭据内容的 SHA-256，回放时可复算。 */
  token: string;
}

export interface Page {
  index: number;
  id: string;
  /** 页面 content 的实际 UTF-8 字节数。 */
  bytes: number;
  sha256: string;
  /** 独立可读的 WebVTT 页面文本。 */
  content: string;
  /** 本页出现条目覆盖的最早开始 / 最晚结束（原时间）。 */
  covers: { start: number; end: number } | null;
  occurrences: PageOccurrence[];
}

export interface PageRejection {
  code: "cue_exceeds_page";
  cue: string;
  key: string;
  source: { from: number; to: number };
  timing: { from: number; to: number };
  lineNumber: number;
  start: number;
  end: number;
  rows: string[];
  entryBytes: number;
  headerBytes: number;
  limit: number;
  reason: string;
}

export interface ContinuityRecord {
  key: string;
  cue: string;
  source: { from: number; to: number };
  timing: { from: number; to: number };
  start: number;
  end: number;
  align: Cue["align"];
  line: number | null;
  rows: string[];
  primaryPage: number;
  appearances: { page: number; role: OccurrenceRole; blockBytes: number }[];
}

export interface PageProof {
  schema: string;
  track: string;
  film: string;
  language: string;
  version: string;
  limit: number;
  window: TimeWindow | null;
  pages: number;
  occurrences: number;
  primary: number;
  continuations: number;
  links: number;
  rejected: number;
  bytes: number[];
  hashes: string[];
  linkTokens: string[];
  seal: string;
}

export interface PagePackage {
  schema: typeof PAGE_SCHEMA;
  kind: "caption-page-package";
  encoding: typeof PAGE_ENCODING;
  lineEnding: typeof PAGE_LINE_ENDING;
  limit: number;
  window: TimeWindow | null;
  track: { film: string; language: string; version: string; digest: string; size: number };
  pages: Page[];
  links: PageLink[];
  continuity: ContinuityRecord[];
  rejected: PageRejection[];
  proof: PageProof;
}

export interface PageWindowReport {
  schema: typeof WINDOWS_SCHEMA;
  kind: "caption-page-windows";
  encoding: typeof PAGE_ENCODING;
  limit: number;
  windows: { id: string; from: number; to: number; package: PagePackage }[];
  seal: string;
}

export interface ReplayEvent {
  page: number;
  cue: string;
  key: string;
  role: OccurrenceRole;
  action: "start" | "continue";
  start: number;
  end: number;
}

export interface ReplayResult {
  verified: true;
  schema: string;
  pages: number;
  occurrences: number;
  records: number;
  continuations: number;
  links: number;
  order: ReplayEvent[];
  /** 去重后按原记录顺序还原的确认字幕（内容与原时间齐全）。 */
  cues: { id: string; start: number; end: number; align: Cue["align"]; line: number | null; rows: string[] }[];
  rejected: PageRejection[];
  byteCheck: { limit: number; maxPageBytes: number; allWithinLimit: boolean };
  readability: { page: number; cues: number }[];
}

function sha(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\u00a0", "&nbsp;").replaceAll("\u200e", "&lrm;").replaceAll("\u200f", "&rlm;");
}

/** 一条记录在页面中的规范序列化块（含结尾空行），与制作/交付序列化一致。 */
export function cueBlock(cue: Cue): string {
  const settings = " align:" + cue.align + (cue.line !== null ? " line:" + cue.line : "");
  return [cue.id, clock(cue.start) + " --> " + clock(cue.end) + settings,
    ...cue.rows.map(row => escapeText(row.text)), ""].join("\n") + "\n";
}

export function recordKey(track: Track, cue: Cue): string {
  return track.digest + "#" + cue.id + "@" + cue.original.from + "-" + cue.original.to;
}

export function validateWindow(window: TimeWindow | undefined): TimeWindow | null {
  if (window === undefined) return null;
  const { from, to } = window;
  demand(Number.isSafeInteger(from) && Number.isSafeInteger(to) &&
    from >= 0 && to > from && to <= MAX_WINDOW_TIME, "page_window", 0, 0, "换页时间范围无效");
  return { id: window.id, from, to };
}

function selectCues(track: Track, window: TimeWindow | null): Cue[] {
  if (!window) return [...track.cues];
  return track.cues.filter(cue => cue.start < window.to && window.from < cue.end);
}

interface DraftOccurrence {
  key: string;
  cue: Cue;
  role: OccurrenceRole;
  block: string;
  size: number;
  appearance: number;
}

interface DraftPage {
  occs: DraftOccurrence[];
  bytes: number;
  /** 进入该页所属段时的换页时刻；主页 0 为 null。 */
  turn: number | null;
}

function newDraft(turn: number | null = null): DraftPage {
  return { occs: [], bytes: PAGE_HEADER_BYTES, turn };
}

/** 相邻两页中同一原记录的交集凭据（构建与复算共用，保证序列化一致）。 */
function sharedEntries(left: Page, right: Page): PageSharedEntry[] {
  const rightByKey = new Map(right.occurrences.map(occ => [occ.key, occ]));
  const map = new Map<string, PageSharedEntry>();
  for (const occ of left.occurrences) {
    const other = rightByKey.get(occ.key);
    if (!other) continue;
    map.set(occ.key, {
      key: occ.key, cue: occ.cue, source: occ.source,
      roles: [occ.role, other.role], pages: [left.index, right.index],
    });
  }
  return [...map.values()].sort((a, b) => a.cue < b.cue ? -1 : Number(a.cue > b.cue));
}

function linkCanonical(link: Pick<PageLink, "from" | "to" | "turn" | "prevSha256" | "nextSha256" | "shared">): string {
  return JSON.stringify({
    schema: 1,
    from: link.from,
    to: link.to,
    turn: link.turn,
    prev: link.prevSha256,
    next: link.nextSha256,
    shared: link.shared.map(row => [row.key, row.cue, row.source.from, row.source.to]),
  });
}

/**
 * 生成换页分包。不抛“装不下”错误：超大条目进入 rejected，其余页面照常产出。
 * 仅当材料本身不完整且未显式允许前缀时才拒绝处理。
 */
export function paginate(track: Track, options: PageOptions): PagePackage {
  const limit = integer(options.limit, 1, MAX_LIMIT, "page_limit");
  const window = validateWindow(options.window);
  if (!options.partial) {
    demand(track.completed, "incomplete", 0, 0, "材料未读完整，不能生成换页包；排查前缀可使用 partial");
  }
  const selected = selectCues(track, window);

  const rejected: PageRejection[] = [];
  // 每个原记录的出现序号（主页占 1，第一次续页为 2）。
  const appearances = new Map<string, number>();
  const nextAppearance = (key: string) => {
    const n = (appearances.get(key) ?? 1) + 1;
    appearances.set(key, n);
    return n;
  };

  const makePrimary = (cue: Cue): DraftOccurrence => ({
    key: recordKey(track, cue), cue, role: "primary",
    block: cueBlock(cue), size: Buffer.byteLength(cueBlock(cue), "utf8"), appearance: 1,
  });

  // 单条容量审查：页面必须带 WEBVTT 签名头，故按整页实际字节判定。
  const feasible: DraftOccurrence[] = [];
  for (const cue of selected) {
    const primary = makePrimary(cue);
    if (PAGE_HEADER_BYTES + primary.size > limit) {
      rejected.push({
        code: "cue_exceeds_page", cue: cue.id, key: primary.key,
        source: { ...cue.original }, timing: { ...cue.timing }, lineNumber: cue.lineNumber,
        start: cue.start, end: cue.end, rows: cue.rows.map(row => row.text),
        entryBytes: primary.size, headerBytes: PAGE_HEADER_BYTES, limit,
        reason: "单条字幕的实际编码超过单页字节上限，拒绝该窗口且不改动文本",
      });
      continue;
    }
    appearances.set(primary.key, 1);
    feasible.push(primary);
  }

  // 阶段一：按容量贪心把主记录切成主页（每页是连续记录片，严格不超限）。
  const homes: DraftPage[] = [];
  let home = newDraft();
  for (const occ of feasible) {
    if (home.bytes + occ.size > limit) {
      demand(home.occs.length > 0, "page_pack", occ.cue.original.from, occ.cue.lineNumber, "空页无法容纳记录");
      homes.push(home);
      home = newDraft();
    }
    home.occs.push(occ);
    home.bytes += occ.size;
  }
  if (home.occs.length || homes.length === 0) homes.push(home);

  // 阶段二：计算每个主页边界上仍在显示的记录，生成续页（完整复制同一原记录块）。
  // 最终页序列：H0, 跨 H0→H1 的续页…, H1, 跨 H1→H2 的续页…, H2, …
  const groups = homes.filter(home => home.occs.length > 0);
  const drafts: DraftPage[] = groups.length > 0 ? [groups[0]!] : [];
  for (let j = 1; j < groups.length; j++) {
    const previous = groups[j - 1]!;
    const nextHome = groups[j]!;
    const turn = nextHome.occs[0]!.cue.start;
    const crossing = previous.occs.filter(occ =>
      occ.cue.start <= turn && occ.cue.end > turn);
    // 同一时刻多条固定范围可能争同一页容量：续页同样贪心装箱，超限就拆成连续续页。
    let carryPage = newDraft(turn);
    for (const source of crossing) {
      const carry: DraftOccurrence = {
        key: source.key, cue: source.cue, role: "continuation",
        block: source.block, size: source.size, appearance: nextAppearance(source.key),
      };
      if (carryPage.bytes + carry.size > limit) {
        drafts.push(carryPage);
        carryPage = newDraft(turn);
      }
      carryPage.occs.push(carry);
      carryPage.bytes += carry.size;
    }
    if (carryPage.occs.length) drafts.push(carryPage);
    nextHome.turn = turn;
    drafts.push(nextHome);
  }

  // 阶段三：物化页面文本、字节与摘要，并编制页间凭据。
  const pages: Page[] = drafts.map((draft, index) => {
    const content = PAGE_HEADER + draft.occs.map(occ => occ.block).join("");
    const bytes = Buffer.byteLength(content, "utf8");
    demand(bytes <= limit, "page_limit", 0, 0, "页面字节超出站点上限");
    const occurrences: PageOccurrence[] = draft.occs.map(occ => ({
      key: occ.key, cue: occ.cue.id, role: occ.role,
      start: occ.cue.start, end: occ.cue.end, align: occ.cue.align, line: occ.cue.line,
      rows: occ.cue.rows.map(row => row.text),
      source: { ...occ.cue.original }, timing: { ...occ.cue.timing }, lineNumber: occ.cue.lineNumber,
      page: index + 1, appearance: occ.appearance, blockBytes: occ.size,
    }));
    const starts = occurrences.map(row => row.start);
    const ends = occurrences.map(row => row.end);
    return {
      index: index + 1, id: "page-" + String(index + 1).padStart(4, "0"),
      bytes, sha256: sha(content), content,
      covers: occurrences.length ? { start: Math.min(...starts), end: Math.max(...ends) } : null,
      occurrences,
    };
  });

  const links: PageLink[] = [];
  for (let i = 0; i + 1 < pages.length; i++) {
    const left = pages[i]!;
    const right = pages[i + 1]!;
    const turn = drafts[i + 1]!.turn ?? drafts[i]!.turn ?? right.occurrences[0]?.start ?? left.covers?.end ?? 0;
    const link: PageLink = {
      from: left.index, to: right.index, turn,
      prevSha256: left.sha256, nextSha256: right.sha256,
      shared: sharedEntries(left, right),
      token: "",
    };
    link.token = sha(linkCanonical(link));
    links.push(link);
  }

  // 同一原记录的全部出现归账（去重回放的依据）。
  const continuityMap = new Map<string, ContinuityRecord>();
  for (const page of pages) {
    for (const occ of page.occurrences) {
      let record = continuityMap.get(occ.key);
      if (!record) {
        record = {
          key: occ.key, cue: occ.cue, source: occ.source, timing: occ.timing,
          start: occ.start, end: occ.end, align: occ.align, line: occ.line, rows: occ.rows,
          primaryPage: occ.page, appearances: [],
        };
        continuityMap.set(occ.key, record);
      }
      record.appearances.push({ page: occ.page, role: occ.role, blockBytes: occ.blockBytes });
    }
  }
  const continuity = [...continuityMap.values()].sort((a, b) =>
    a.start - b.start || a.source.from - b.source.from || (a.cue < b.cue ? -1 : Number(a.cue > b.cue)));

  const primaryCount = pages.reduce((n, page) => n + page.occurrences.filter(o => o.role === "primary").length, 0);
  const continuationCount = pages.reduce((n, page) => n + page.occurrences.filter(o => o.role === "continuation").length, 0);
  const proofBase: Omit<PageProof, "seal"> = {
    schema: PAGE_SCHEMA, track: track.digest, film: track.film, language: track.language,
    version: track.version, limit, window,
    pages: pages.length, occurrences: primaryCount + continuationCount,
    primary: primaryCount, continuations: continuationCount, links: links.length,
    rejected: rejected.length,
    bytes: pages.map(page => page.bytes), hashes: pages.map(page => page.sha256),
    linkTokens: links.map(link => link.token),
  };
  const proof: PageProof = { ...proofBase, seal: sha(JSON.stringify(proofBase)) };

  return {
    schema: PAGE_SCHEMA, kind: "caption-page-package",
    encoding: PAGE_ENCODING, lineEnding: PAGE_LINE_ENDING,
    limit, window,
    track: { film: track.film, language: track.language, version: track.version, digest: track.digest, size: track.size },
    pages, links, continuity, rejected, proof,
  };
}

/** 两条及以上固定范围分别分包，互不影响；某个范围出现超大条目时只登记该范围的拒绝。 */
export function paginateWindows(track: Track, limit: number, windows: TimeWindow[]): PageWindowReport {
  demand(Array.isArray(windows) && windows.length >= 1 && windows.length <= 32,
    "page_window", 0, 0, "请提供一到三十二个固定时间范围");
  const normalized = windows.map((row, index) => {
    const window = validateWindow(row);
    return { id: row.id ?? "range-" + String(index + 1).padStart(2, "0"), from: window!.from, to: window!.to };
  });
  const ids = new Set(normalized.map(row => row.id));
  demand(ids.size === normalized.length, "page_window", 0, 0, "固定范围标识重复");
  const grouped = normalized.map(window => ({
    id: window.id, from: window.from, to: window.to,
    package: paginate(track, { limit, window }),
  }));
  const seal = sha(JSON.stringify({
    schema: WINDOWS_SCHEMA, limit,
    windows: grouped.map(row => ({ id: row.id, from: row.from, to: row.to, seal: row.package.proof.seal })),
  }));
  return {
    schema: WINDOWS_SCHEMA, kind: "caption-page-windows", encoding: PAGE_ENCODING, limit,
    windows: grouped, seal,
  };
}

function asPackage(value: unknown): PagePackage {
  demand(value !== null && typeof value === "object" && (value as PagePackage).schema === PAGE_SCHEMA &&
    Array.isArray((value as PagePackage).pages), "page_package", 0, 0, "不是字幕换页包");
  return value as PagePackage;
}

/** 复算每页字节/摘要、独立可读性、页间凭据链与回执封印；可选对照原轨道身份。 */
export function verifyPackage(value: unknown, track?: Track): { verified: true; readability: ReplayResult["readability"] } {
  const pkg = asPackage(value);
  demand(pkg.encoding === PAGE_ENCODING && pkg.lineEnding === PAGE_LINE_ENDING,
    "page_encoding", 0, 0, "页面编码或换行约定不受支持");
  demand(Number.isInteger(pkg.limit) && pkg.limit >= 1 && pkg.limit <= MAX_LIMIT,
    "page_limit", 0, 0, "页字节上限无效");
  if (track) {
    demand(pkg.track.digest === track.digest && pkg.track.size === track.size &&
      pkg.track.film === track.film && pkg.track.language === track.language && pkg.track.version === track.version,
      "page_identity", 0, 0, "换页包与所核对的字幕原件身份不符");
  }

  const readability: ReplayResult["readability"] = [];
  for (const page of pkg.pages) {
    const actualBytes = Buffer.byteLength(page.content, "utf8");
    demand(actualBytes === page.bytes, "page_bytes", page.index, 0, "第 " + page.index + " 页字节数与实际编码不符");
    demand(page.bytes <= pkg.limit, "page_over_limit", page.index, 0, "第 " + page.index + " 页超过字节限额");
    demand(sha(page.content) === page.sha256, "page_hash", page.index, 0, "第 " + page.index + " 页摘要不匹配");
    demand(page.id === "page-" + String(page.index).padStart(4, "0"), "page_order", page.index, 0, "页序号不连续");
    // 相邻页必须各自可读：把页面文本当作独立 WebVTT 完整解析。
    const parser = createVtt();
    parser.push(Buffer.from(page.content, "utf8"));
    const captions = parser.finish();
    demand(captions.cues.length === page.occurrences.length, "page_readable", page.index, 0,
      "第 " + page.index + " 页不能作为独立字幕读完");
    captions.cues.forEach((cue, i) => {
      const occ = page.occurrences[i]!;
      demand(cue.id === occ.cue && cue.start === occ.start && cue.end === occ.end &&
        cue.align === occ.align && cue.line === occ.line &&
        cue.rows.map(row => row.text).join("\u0000") === occ.rows.join("\u0000"),
        "page_readable", page.index, cue.lineNumber, "第 " + page.index + " 页的条目与凭据记录不一致");
    });
    readability.push({ page: page.index, cues: captions.cues.length });
  }

  for (const link of pkg.links) {
    demand(link.from + 1 === link.to && link.from >= 1 && link.to <= pkg.pages.length,
      "page_link", link.from, 0, "页间凭据顺序有误");
    const left = pkg.pages[link.from - 1]!;
    const right = pkg.pages[link.to - 1]!;
    demand(link.prevSha256 === left.sha256 && link.nextSha256 === right.sha256,
      "page_chain", link.from, 0, "页间凭据绑定的页摘要不符");
    demand(JSON.stringify(link.shared) === JSON.stringify(sharedEntries(left, right)),
      "page_credential", link.from, 0, "页间凭据列出的跨页记录与实际页面不符");
    demand(link.token === sha(linkCanonical(link)), "page_credential_token", link.from, 0, "页间凭据令牌无法复算");
  }

  const proof = pkg.proof as PageProof & { seal?: string };
  const seal = proof.seal;
  demand(typeof seal === "string" && /^[a-f0-9]{64}$/.test(seal), "page_seal", 0, 0, "换页包缺少回执封印");
  const base = { ...proof };
  delete (base as Partial<PageProof>).seal;
  demand(sha(JSON.stringify(base)) === seal, "page_seal", 0, 0, "换页包回执封印与内容不符");

  // 归账与出现角色必须自洽：每个键恰有一个 primary，且主页早于所有续页。
  const primaryKeys = new Set<string>();
  for (const record of pkg.continuity) {
    const primary = record.appearances.find(row => row.role === "primary");
    demand(primary && primary.page === record.primaryPage, "continuity", record.source.from, 0,
      "原记录 " + record.cue + " 缺少唯一主页");
    demand(!primaryKeys.has(record.key), "continuity", record.source.from, 0, "同一原记录被重复建账");
    primaryKeys.add(record.key);
    for (const appearance of record.appearances) {
      if (appearance.role === "continuation") demand(appearance.page > record.primaryPage,
        "continuity", record.source.from, 0, "续页不得早于主页");
    }
  }
  return { verified: true, readability };
}

/** 按实际换页顺序回放：跨页出现归同一原记录，续现只算 continue，不产生重复播放。 */
export function replayPackage(value: unknown, track?: Track): ReplayResult {
  const pkg = asPackage(value);
  const { readability } = verifyPackage(pkg, track);
  const seen = new Map<string, ReplayEvent>();
  const order: ReplayEvent[] = [];
  for (const page of pkg.pages) {
    for (const occ of page.occurrences) {
      const known = seen.get(occ.key);
      const action: ReplayEvent["action"] = known ? "continue" : "start";
      demand(action === "start" ? occ.role === "primary" : occ.role === "continuation",
        "replay_order", page.index, 0, "页面出现顺序与原记录身份不一致");
      const event: ReplayEvent = {
        page: page.index, cue: occ.cue, key: occ.key, role: occ.role, action,
        start: occ.start, end: occ.end,
      };
      order.push(event);
      seen.set(occ.key, event);
    }
  }
  const cues = pkg.continuity.map(record => ({
    id: record.cue, start: record.start, end: record.end,
    align: record.align, line: record.line, rows: record.rows,
  }));
  const maxPageBytes = Math.max(0, ...pkg.pages.map(page => page.bytes));
  return {
    verified: true, schema: pkg.schema, pages: pkg.pages.length,
    occurrences: order.length, records: cues.length,
    continuations: order.filter(event => event.action === "continue").length,
    links: pkg.links.length, order, cues, rejected: pkg.rejected,
    byteCheck: { limit: pkg.limit, maxPageBytes, allWithinLimit: maxPageBytes <= pkg.limit },
    readability,
  };
}

/** 回放单包或多条固定范围的组包。 */
export function replayReport(value: unknown, track?: Track): ReplayResult | {
  verified: true; schema: typeof WINDOWS_SCHEMA; limit: number;
  windows: { id: string; from: number; to: number; replay: ReplayResult }[];
} {
  if (value !== null && typeof value === "object" && (value as PageWindowReport).schema === WINDOWS_SCHEMA) {
    const report = value as PageWindowReport;
    const sealBase = sha(JSON.stringify({
      schema: WINDOWS_SCHEMA, limit: report.limit,
      windows: report.windows.map(row => ({ id: row.id, from: row.from, to: row.to, seal: row.package.proof.seal })),
    }));
    demand(report.seal === sealBase, "page_seal", 0, 0, "固定范围组包封印不符");
    return {
      verified: true, schema: WINDOWS_SCHEMA, limit: report.limit,
      windows: report.windows.map(row => ({
        id: row.id, from: row.from, to: row.to, replay: replayPackage(row.package, track),
      })),
    };
  }
  return replayPackage(value, track);
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9_.-]/g, "_");
}

/** 把包落为可直接交给设备缓存的页文件（每页一个 .vtt）加 package.json。 */
export async function writePageBundle(dir: string, report: PagePackage | PageWindowReport): Promise<{ dir: string; files: string[] }> {
  await mkdir(join(dir, "pages"), { recursive: true });
  const files: string[] = [];
  const manifest = join(dir, "package.json");
  await writeFile(manifest, JSON.stringify(report, null, 2) + "\n", "utf8");
  files.push(manifest);
  const groups: { scope: string; pkg: PagePackage }[] =
    report.schema === WINDOWS_SCHEMA
      ? report.windows.map(row => ({ scope: safeName(row.id) + "-", pkg: row.package }))
      : [{ scope: "", pkg: report }];
  for (const group of groups) {
    for (const page of group.pkg.pages) {
      const name = "pages/" + group.scope + "page-" + String(page.index).padStart(4, "0") + ".vtt";
      const target = join(dir, name);
      await writeFile(target, page.content, "utf8");
      files.push(target);
    }
  }
  return { dir, files };
}

// 便于按不同命名习惯引用同一套实现。
export { paginate as buildPagePackage, paginate as pageTrack, paginate as buildPages,
  paginate as splitPages, paginate as createPagePackage, paginate as makePages, paginate as planPages };
export { replayPackage as replayPages, replayPackage as replay,
  verifyPackage as verifyPages, verifyPackage as verifyPagePackage, paginateWindows as pageWindows,
  paginateWindows as paginateRanges };
