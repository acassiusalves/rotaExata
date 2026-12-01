import { createHmac, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { FieldPath, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { earningsScopeId } from '../src/lib/server/earnings/actor';
import { earningsSupabaseUrl } from '../src/lib/server/earnings/transport';
import {
  boardServiceSearchValues, countStaffBoardServices, readStaffBoardIndependent, readStaffBoardPage,
  type StaffBoardPage,
} from '../src/lib/server/staff/route-board';
import { boardDocumentId, boardKinds, boardRpc, drainBoardQueue, type BoardBinding, type BoardKind } from '../src/lib/server/staff/route-board-store';
import { staffRouteRevision } from '../src/lib/server/staff/route-commands';
import { routeRevisionSchema, staffBoardPageSize, staffBoardQuery, type StaffBoardQuery } from '../src/lib/staff/route-contract';

const maxBatch = 120;
const maxWorkerBatch = 60;
const maxPrivateFileSize = 1024 * 1024;
const counter = z.number().int().nonnegative().safe();
const manifestRow = z.object({ documentId: boardDocumentId, revision: routeRevisionSchema });
type ManifestRow = z.infer<typeof manifestRow>;
type Difference = { documentId: string; source: string | null; mirror: string | null };
const queueHealth = z.object({
  pending: counter, failed: counter, recentEvents: counter.optional(),
  oldestPendingSeconds: z.number().nonnegative().nullable().optional(),
  p95LagMs: z.number().nonnegative().nullable().optional(), maxLagMs: z.number().nonnegative().nullable().optional(),
});
const progress = z.object({ after: boardDocumentId.nullable(), acknowledged: counter, complete: z.boolean() });
const checkpointSchema = z.object({
  version: z.literal(1),
  project: z.string(), scopeId: z.string().uuid(), destination: z.string().url(),
  sweep: z.string().uuid(),
  collections: z.object({ routes: progress, services: progress, routeChangeNotifications: progress }),
  batch: z.object({ kind: z.enum(boardKinds), ids: boardDocumentId.array().min(1).max(maxBatch) }).nullable(),
});
type Checkpoint = z.infer<typeof checkpointSchema>;
type Mode = 'backfill' | 'reconcile' | 'compare';
type Options = {
  mode: Mode; project: string; checkpoint?: string; queryFile?: string; repair: boolean;
  batchSize: number; throttleMs: number; settleMs: number; maxPasses: number;
};
type Context = { db: Firestore; binding: BoardBinding; options: Options; signal: AbortSignal };

class OperatorError extends Error {}

function emit(summary: object) {
  process.stdout.write(JSON.stringify(summary) + '\n');
}

function usage() {
  process.stdout.write([
    'node --env-file=<private-env> --import tsx scripts/rota-board-reconcile.ts <command> --project <id> [options]',
    '  backfill --checkpoint <private-file> [--batch-size 60] [--throttle-ms 150] [--settle-seconds 60]',
    '  reconcile [--repair] [--max-passes 6] [--batch-size 60] [--throttle-ms 150] [--settle-seconds 60]',
    '  compare [--query-file <private-json-array>] [--throttle-ms 150]',
  ].join('\n') + '\n');
}

function readOptions(): Options | undefined {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ allowPositionals: true, options: {
      help: { type: 'boolean' }, project: { type: 'string' }, checkpoint: { type: 'string' },
      repair: { type: 'boolean' }, 'query-file': { type: 'string' }, 'batch-size': { type: 'string' },
      'throttle-ms': { type: 'string' }, 'settle-seconds': { type: 'string' }, 'max-passes': { type: 'string' },
    } });
  } catch {
    throw new OperatorError('invalid_arguments');
  }
  const { values, positionals: [mode, ...extra] } = parsed;
  if (values.help) { usage(); return; }
  const project = values.project;
  const checkpoint = values.checkpoint;
  const queryFile = values['query-file'];
  const repair = values.repair === true;
  if ((mode !== 'backfill' && mode !== 'reconcile' && mode !== 'compare') || extra.length ||
      typeof project !== 'string' || !/^[a-z][a-z0-9-]{4,29}$/.test(project) ||
      (mode === 'backfill' ? typeof checkpoint !== 'string' || !checkpoint : checkpoint !== undefined) ||
      (mode !== 'compare' && queryFile !== undefined) || (mode !== 'reconcile' && repair) ||
      (mode !== 'reconcile' && values['max-passes'] !== undefined) ||
      (mode === 'compare' && (values['batch-size'] !== undefined || values['settle-seconds'] !== undefined))) {
    throw new OperatorError('invalid_arguments');
  }
  function integer(name: string, fallback: number, min: number, max: number) {
    const value = values[name];
    if (value === undefined) return fallback;
    const number = Number(value);
    if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
      throw new OperatorError('invalid_arguments');
    }
    return number;
  }
  return {
    mode, project, checkpoint: typeof checkpoint === 'string' ? resolve(checkpoint) : undefined,
    queryFile: typeof queryFile === 'string' ? resolve(queryFile) : undefined, repair,
    batchSize: integer('batch-size', 60, 1, maxBatch), throttleMs: integer('throttle-ms', 150, 0, 10_000),
    settleMs: 1000 * integer('settle-seconds', 60, 1, 600), maxPasses: integer('max-passes', 6, 2, 20),
  };
}

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code;
}

async function readPrivateJson(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.() ||
        stat.size > maxPrivateFileSize) throw new OperatorError('private_file_required');
    return JSON.parse(await file.readFile('utf8')) as unknown;
  } finally {
    await file.close();
  }
}

async function recoverLock(path: string) {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) return false;
    const markers = await readdir(path);
    if (markers.length !== 1 || !/^owner-[0-9a-f-]{36}\.json$/.test(markers[0])) return false;
    const marker = join(path, markers[0]);
    const owner = z.object({ host: z.string(), pid: z.number().int().positive().max(2147483647) })
      .parse(await readPrivateJson(marker));
    if (owner.host !== hostname()) return false;
    try {
      process.kill(owner.pid, 0);
      return false;
    } catch (error) {
      if (errorCode(error) !== 'ESRCH') return false;
    }
    // The unique marker can only be removed by one recovering process.
    await unlink(marker);
    await rmdir(path);
    return true;
  } catch {
    return false;
  }
}

async function lockCheckpoint(path: string) {
  const lockPath = path + '.lock';
  try {
    await mkdir(lockPath, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw new OperatorError('checkpoint_unwritable');
    if (!await recoverLock(lockPath)) throw new OperatorError('checkpoint_busy');
    await mkdir(lockPath, { mode: 0o700 }).catch(retryError => {
      throw new OperatorError(errorCode(retryError) === 'EEXIST' ? 'checkpoint_busy' : 'checkpoint_unwritable');
    });
  }
  const marker = join(lockPath, 'owner-' + randomUUID() + '.json');
  try {
    await writeFile(marker, JSON.stringify({ host: hostname(), pid: process.pid }), { mode: 0o600, flag: 'wx' });
  } catch {
    await unlink(marker).catch(() => {});
    await rmdir(lockPath).catch(() => {});
    throw new OperatorError('checkpoint_unwritable');
  }
  return async () => {
    await unlink(marker);
    await rmdir(lockPath);
  };
}

async function saveCheckpoint(path: string, checkpoint: Checkpoint) {
  const temporary = path + '.' + randomUUID();
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(checkpoint) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
    const directory = await open(dirname(path), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function loadCheckpoint(path: string, binding: BoardBinding) {
  const destination = earningsSupabaseUrl();
  let raw: unknown;
  try {
    raw = await readPrivateJson(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw new OperatorError('checkpoint_unreadable');
    const empty = () => ({ after: null, acknowledged: 0, complete: false });
    const checkpoint: Checkpoint = {
      version: 1, project: binding.sourceProject, scopeId: binding.scopeId, destination,
      sweep: randomUUID(), collections: { routes: empty(), services: empty(), routeChangeNotifications: empty() }, batch: null,
    };
    await saveCheckpoint(path, checkpoint);
    return checkpoint;
  }
  const checkpoint = checkpointSchema.safeParse(raw);
  if (!checkpoint.success) throw new OperatorError('checkpoint_invalid');
  const state = checkpoint.data;
  if (state.project !== binding.sourceProject || state.scopeId !== binding.scopeId || state.destination !== destination) {
    throw new OperatorError('checkpoint_binding_mismatch');
  }
  if (state.batch) {
    const { kind, ids } = state.batch;
    const collection = state.collections[kind];
    if (collection.complete) throw new OperatorError('checkpoint_invalid');
    checkOrder(ids, collection.after);
  }
  return state;
}

function compareIds(a: string, b: string) {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function checkOrder(ids: string[], after: string | null) {
  for (const id of ids) {
    if (after !== null && compareIds(id, after) <= 0) throw new OperatorError('manifest_order_invalid');
    after = id;
  }
}

function revision(snapshot: DocumentSnapshot) {
  if (!snapshot.exists) return null;
  const value = staffRouteRevision(snapshot.updateTime);
  if (!value) throw new OperatorError('source_revision_missing');
  return value;
}

async function sourcePage(ctx: Context, kind: BoardKind, after: string | null) {
  const query = ctx.db.collection(kind).orderBy(FieldPath.documentId()).select().limit(ctx.options.batchSize);
  const rows = await (after ? query.startAfter(after) : query).get();
  return manifestRow.array().parse(rows.docs.map(doc => ({ documentId: doc.id, revision: revision(doc) })));
}

async function mirrorPage(ctx: Context, kind: BoardKind, after: string | null) {
  return manifestRow.array().max(ctx.options.batchSize).parse(await boardRpc(ctx.binding, 'manifest', {
    p_kind: kind, p_after: after, p_limit: ctx.options.batchSize,
  }));
}

async function enqueue(ctx: Context, sweep: string, kind: BoardKind, ids: string[]) {
  const response = await boardRpc<{ accepted: number }>(ctx.binding, 'enqueue', {
    p_events: ids.map(documentId => ({
      eventId: 'sweep-' + createHmac('sha256', sweep).update(kind + '\0' + documentId).digest('hex'),
      kind, documentId, occurredAt: null,
    })),
  });
  if (response?.accepted !== ids.length) throw new OperatorError('queue_ack_incomplete');
}

function pause(ctx: Context, milliseconds = ctx.options.throttleMs) {
  return delay(milliseconds, undefined, { signal: ctx.signal });
}

async function readQueueHealth(ctx: Context) {
  return queueHealth.parse(await boardRpc(ctx.binding, 'health', { p_heartbeat: false }));
}

function queueSummary({ failed, ...counts }: z.infer<typeof queueHealth>) {
  return { ...counts, pendingWithFailures: failed };
}

async function settleQueue(ctx: Context) {
  const started = performance.now();
  let health = await readQueueHealth(ctx);
  const processed = { claimed: 0, applied: 0, superseded: 0, failed: 0 };
  while (health.pending && performance.now() - started < ctx.options.settleMs) {
    ctx.signal.throwIfAborted();
    const result = await drainBoardQueue(ctx.db, ctx.binding, Math.min(ctx.options.batchSize, maxWorkerBatch));
    for (const key of Object.keys(processed) as (keyof typeof processed)[]) processed[key] += result[key];
    await pause(ctx, result.claimed ? ctx.options.throttleMs : 1000);
    health = await readQueueHealth(ctx);
  }
  emit({ mode: ctx.options.mode, stage: 'drain', ...processed, ...queueSummary(health),
    elapsedMs: Math.round(performance.now() - started) });
  return health;
}

async function backfill(ctx: Context, path: string) {
  const unlock = await lockCheckpoint(path);
  try {
    const checkpoint = await loadCheckpoint(path, ctx.binding);
    const started = performance.now();
    for (const kind of boardKinds) {
      const collection = checkpoint.collections[kind];
      while (!collection.complete) {
        ctx.signal.throwIfAborted();
        if (!checkpoint.batch) {
          const ids = (await sourcePage(ctx, kind, collection.after)).map(row => row.documentId);
          checkOrder(ids, collection.after);
          if (!ids.length) {
            collection.complete = true;
            await saveCheckpoint(path, checkpoint);
            break;
          }
          // Persist the exact batch before enqueue so a lost ACK can replay the same events.
          checkpoint.batch = { kind, ids };
          await saveCheckpoint(path, checkpoint);
        }
        if (checkpoint.batch.kind !== kind) throw new OperatorError('checkpoint_invalid');
        const { ids } = checkpoint.batch;
        ctx.signal.throwIfAborted();
        await enqueue(ctx, checkpoint.sweep, kind, ids);
        collection.after = ids[ids.length - 1];
        collection.acknowledged += ids.length;
        checkpoint.batch = null;
        await saveCheckpoint(path, checkpoint);
        emit({ mode: 'backfill', collection: kind, batch: ids.length, acknowledged: collection.acknowledged });
        ctx.signal.throwIfAborted();
        await drainBoardQueue(ctx.db, ctx.binding, Math.min(ids.length, maxWorkerBatch));
        await pause(ctx);
      }
    }
    const health = await settleQueue(ctx);
    emit({ mode: 'backfill', acknowledged: Object.fromEntries(boardKinds.map(kind => [kind, checkpoint.collections[kind].acknowledged])),
      ...queueSummary(health), elapsedMs: Math.round(performance.now() - started) });
    return health.pending === 0 && health.failed === 0;
  } finally {
    await unlock();
  }
}

async function* manifest(ctx: Context, kind: BoardKind, page: typeof sourcePage) {
  let after: string | null = null;
  for (;;) {
    ctx.signal.throwIfAborted();
    const rows = await page(ctx, kind, after);
    checkOrder(rows.map(row => row.documentId), after);
    yield* rows;
    if (rows.length < ctx.options.batchSize) return;
    after = rows[rows.length - 1].documentId;
    await pause(ctx);
  }
}

async function diffCollection(ctx: Context, kind: BoardKind) {
  const source = manifest(ctx, kind, sourcePage);
  const mirror = manifest(ctx, kind, mirrorPage);
  let [a, b] = await Promise.all([source.next(), mirror.next()]);
  const differences = new Map<string, Difference>();
  const counts = { source: 0, mirror: 0, missingInMirror: 0, missingInSource: 0, differentRevision: 0 };
  while (!a.done || !b.done) {
    const order = a.done ? 1 : b.done ? -1 : compareIds(a.value.documentId, b.value.documentId);
    if (order < 0 && !a.done) {
      differences.set(a.value.documentId, { documentId: a.value.documentId, source: a.value.revision, mirror: null });
      counts.source++;
      counts.missingInMirror++;
      a = await source.next();
    } else if (order > 0 && !b.done) {
      differences.set(b.value.documentId, { documentId: b.value.documentId, source: null, mirror: b.value.revision });
      counts.mirror++;
      counts.missingInSource++;
      b = await mirror.next();
    } else if (!a.done && !b.done) {
      if (a.value.revision !== b.value.revision) {
        differences.set(a.value.documentId, { documentId: a.value.documentId, source: a.value.revision, mirror: b.value.revision });
        counts.differentRevision++;
      }
      counts.source++;
      counts.mirror++;
      [a, b] = await Promise.all([source.next(), mirror.next()]);
    }
  }
  return { differences, counts };
}

async function repairDifferences(ctx: Context, kind: BoardKind, stable: Difference[]) {
  const sweep = randomUUID();
  let queued = 0;
  for (let start = 0; start < stable.length; start += ctx.options.batchSize) {
    ctx.signal.throwIfAborted();
    const batch = stable.slice(start, start + ctx.options.batchSize);
    const checked = await ctx.db.getAll(...batch.map(row => ctx.db.collection(kind).doc(row.documentId)), { fieldMask: [] });
    const expected = new Map(batch.map(row => [row.documentId, row.source]));
    // A missing source row must also be absent on a fresh document read.
    const ids = checked.filter(doc => expected.get(doc.id) === revision(doc)).map(doc => doc.id);
    if (!ids.length) continue;
    ctx.signal.throwIfAborted();
    await enqueue(ctx, sweep, kind, ids);
    queued += ids.length;
    await pause(ctx);
  }
  return queued;
}

async function reconcile(ctx: Context) {
  const previous: Partial<Record<BoardKind, Map<string, Difference>>> = {};
  let cleanPasses = 0;
  for (let pass = 1; pass <= ctx.options.maxPasses; pass++) {
    const started = performance.now();
    let mismatches = 0;
    let queued = 0;
    for (const kind of boardKinds) {
      const { differences, counts } = await diffCollection(ctx, kind);
      const stable = [...differences.values()].filter(row => {
        const old = previous[kind]?.get(row.documentId);
        return old?.source === row.source && old?.mirror === row.mirror;
      });
      const repaired = ctx.options.repair ? await repairDifferences(ctx, kind, stable) : 0;
      emit({ mode: 'reconcile', pass, collection: kind, ...counts, stable: stable.length,
        unconfirmed: differences.size - stable.length, queued: repaired });
      previous[kind] = differences;
      mismatches += differences.size;
      queued += repaired;
    }
    const health = queued ? await settleQueue(ctx) : await readQueueHealth(ctx);
    cleanPasses = !mismatches && !health.pending && !health.failed ? cleanPasses + 1 : 0;
    emit({ mode: 'reconcile', pass, mismatches, queued, consecutiveCleanPasses: cleanPasses,
      ...queueSummary(health), elapsedMs: Math.round(performance.now() - started) });
    if (cleanPasses === 2) return true;
    if (pass < ctx.options.maxPasses) await pause(ctx, Math.max(1000, ctx.options.throttleMs));
  }
  return false;
}

async function readSourceBoard(db: Firestore, query: StaffBoardQuery) {
  if (query.part === 'total') return countStaffBoardServices(db, query.q);
  if (query.part === 'independent') return readStaffBoardIndependent(db, query.q);
  return readStaffBoardPage(db, query);
}

async function timed<T>(operation: () => Promise<T>) {
  const started = performance.now();
  const value = await operation();
  return { value, ms: Math.round(performance.now() - started) };
}

function sampleLatency(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1];
  return { count: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: sorted.at(-1) };
}

async function compare(ctx: Context) {
  const { boardResultsMatch } = await import('../src/lib/server/staff/route-board-shadow');
  const rawQueries = ctx.options.queryFile ? await readPrivateJson(ctx.options.queryFile).catch(() => {
    throw new OperatorError('query_file_unreadable');
  }) : [];
  const extraQueries = z.array(z.string().trim().min(1)).max(20).safeParse(rawQueries);
  if (!extraQueries.success) throw new OperatorError('query_file_invalid');

  const counts = { matched: 0, recovered: 0, persistent: 0, changing: 0, offPageSearches: 0 };
  const durations = { firestore: [] as number[], supabase: [] as number[] };
  async function check(part: StaffBoardQuery['part'], page: number, pageSize: number, q = '', offPage = false) {
    ctx.signal.throwIfAborted();
    const query = staffBoardQuery.parse({ view: 'board', part, page, pageSize, q });
    const pair = () => Promise.all([
      timed(() => readSourceBoard(ctx.db, query)),
      timed(() => boardRpc(ctx.binding, 'read', {
        p_part: query.part, p_page: query.page, p_page_size: query.pageSize, p_q: query.q, p_shadow_only: false,
      })),
    ]);
    let [firestore, supabase] = await pair();
    const firstFirestoreMs = firestore.ms;
    const firstSupabaseMs = supabase.ms;
    let retries = 0;
    let stable = false;
    let matches = boardResultsMatch(firestore.value, supabase.value);
    while (!matches && retries < 2) {
      await pause(ctx, Math.max(retries === 0 ? 1000 : 5000, ctx.options.throttleMs));
      const [nextSource, nextMirror] = await pair();
      stable = boardResultsMatch(firestore.value, nextSource.value) && boardResultsMatch(supabase.value, nextMirror.value);
      [firestore, supabase] = [nextSource, nextMirror];
      matches = boardResultsMatch(firestore.value, supabase.value);
      retries++;
    }
    const outcome = matches ? (retries ? 'recovered' : 'matched') : (stable ? 'persistent' : 'changing');
    counts[outcome]++;
    durations.firestore.push(firstFirestoreMs);
    durations.supabase.push(firstSupabaseMs);
    emit({ mode: 'compare', part, page, pageSize, search: Number(Boolean(query.q)), offPage: Number(offPage),
      outcome, retries, firestoreMs: firstFirestoreMs, supabaseMs: firstSupabaseMs });
    await pause(ctx);
    return firestore.value;
  }

  const asPage = (result: Awaited<ReturnType<typeof readSourceBoard>>): StaffBoardPage => {
    if (!('services' in result)) throw new OperatorError('source_board_invalid');
    return result;
  };
  const first = asPage(await check('services', 1, 10));
  const second = asPage(await check('services', 2, 10));
  const observedPages = [second];
  for (const size of staffBoardPageSize.options.map(option => option.value).filter(size => size !== 10)) {
    observedPages.push(asPage(await check('services', 1, size)), asPage(await check('services', 2, size)));
  }
  await check('total', 1, 10);
  await check('independent', 1, 10);

  const firstIds = new Set(first.services.map(({ service }) => service.id));
  const candidates = new Map(observedPages.flatMap(page => page.services)
    .filter(({ service }) => !firstIds.has(service.id)).map(({ service }) => [service.id, service]));
  const checkedTerms = new Set<string>();
  async function checkSearch(term: string) {
    const q = term.trim().toLowerCase();
    if (!q || checkedTerms.has(q)) return;
    checkedTerms.add(q);
    const result = asPage(await check('services', 1, 10, q, true));
    if (result.services.some(item => candidates.has(item.service.id))) return q;
  }
  let offPageTerm: string | undefined;
  for (const service of candidates.values()) {
    offPageTerm = await checkSearch(String(service.code ?? ''));
    if (offPageTerm) break;
  }
  const candidateIds = [...candidates.keys()];
  for (let start = 0; !offPageTerm && start < candidateIds.length; start += maxBatch) {
    const refs = candidateIds.slice(start, start + maxBatch).map(id => ctx.db.collection('services').doc(id));
    const documents = await ctx.db.getAll(...refs, { fieldMask: ['allStops'] });
    for (const doc of documents) {
      for (const value of boardServiceSearchValues(doc.data() ?? {})) {
        if (value.trim().length < 4) continue;
        offPageTerm = await checkSearch(value);
        break;
      }
      if (offPageTerm) break;
    }
  }
  if (offPageTerm) {
    counts.offPageSearches++;
    await check('total', 1, 10, offPageTerm, true);
  }
  for (const q of new Set(['%', '_', ...extraQueries.data.map(query => query.toLowerCase())])) {
    await check('services', 1, 10, q);
    await check('total', 1, 10, q);
    await check('independent', 1, 10, q);
  }
  emit({ mode: 'compare', ...counts, firestore: sampleLatency(durations.firestore), supabase: sampleLatency(durations.supabase) });
  return counts.persistent === 0 && counts.changing === 0 && counts.offPageSearches > 0;
}

async function firebaseAdmin() {
  // The shared initializer may emit SDK exceptions containing credential details.
  const { error, warn } = console;
  try {
    console.error = console.warn = () => {};
    return await import('../src/lib/firebase/admin');
  } finally {
    console.error = error;
    console.warn = warn;
  }
}

async function main(signal: AbortSignal) {
  const options = readOptions();
  if (!options) return;
  const project = options.project;
  if (project !== process.env.ROTA_EARNINGS_SOURCE_PROJECT || project !== process.env.FIREBASE_PROJECT_ID) {
    throw new OperatorError('source_project_mismatch');
  }
  const { adminApp, adminDb } = await firebaseAdmin();
  if (!adminDb || adminApp?.options.projectId !== project) {
    throw new OperatorError('firebase_project_unavailable');
  }
  const ctx: Context = { db: adminDb, binding: { scopeId: earningsScopeId(), sourceProject: project }, options, signal };
  signal.throwIfAborted();
  const finished = options.checkpoint ? await backfill(ctx, options.checkpoint) :
    options.mode === 'reconcile' ? await reconcile(ctx) : await compare(ctx);
  if (!finished) process.exitCode = 2;
}

const controller = new AbortController();
let interruption = 0;
const sigint = () => { interruption = 130; controller.abort(); };
const sigterm = () => { interruption = 143; controller.abort(); };
process.on('SIGINT', sigint);
process.on('SIGTERM', sigterm);
main(controller.signal).catch(error => {
  if (!interruption) process.stderr.write(JSON.stringify({ error: error instanceof OperatorError ? error.message : 'operation_failed' }) + '\n');
  process.exitCode = 1;
}).finally(() => {
  process.off('SIGINT', sigint);
  process.off('SIGTERM', sigterm);
  if (interruption) {
    emit({ interrupted: 1 });
    process.exitCode = interruption;
  }
});
