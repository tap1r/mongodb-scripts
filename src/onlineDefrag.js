// SPDX-License-Identifier: MIT
/*
 *  Name: "onlineDefrag.js"
 *  Version: "1.8.0"
 *  Description: "online compaction"
 *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
 *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
 *  Roadmap: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/ROADMAP.md" (required context)
 *
 *  Notes:
 *  - mongosh only. Do not top-level-await this file.
 *  - --eval must use var (not let/const) for dbName, collName, defragOptions.
 *  - Requires mdblib.js ($MDBLIB, ~/.mongodb, or cwd).
 *  - strategy: naturalReplay (default) | naturalWindow | quantile | shapeQuantile
 *  - replay: 'onExtend' (default) | 'never' | 'always'
 *  - reclaim: 'tail' (default) | 'none'
 *  - Knobs: writeConcurrency (default 8), dirtyBudgetRatio / generationRatio
 *    (default 0.2, AIMD from settled density), reuseFloor (default 0.2),
 *    pageFillRatio, passes, naturalDir (1 | -1), updateDelayMs, updatesSoft,
 *    updatesHard, tfrOverride, shuffleSampleSize, maxLagSeconds,
 *    checkpointTimeoutMs.
 */

// Usage: mongosh [connection options] [--quiet] [-f|--file] </path/to/>onlineDefrag.js

/*
 *  Example:
 *    mongosh [connection options] --eval "var dbName = 'database', collName = 'collection';" -f </path/to/>onlineDefrag.js
 *    mongosh [connection options] --eval "var dbName = 'database', collName = 'collection', defragOptions = { strategy: 'naturalReplay', writeConcurrency: 32, updateDelayMs: 0, replay: 'onExtend' };" -f </path/to/>onlineDefrag.js
 *    mongosh [connection options] --eval "var dbName = 'database', collName = 'collection', defragOptions = { strategy: 'naturalReplay', naturalDir: -1 };" -f </path/to/>onlineDefrag.js
 *    mongosh [connection options] --eval "var dbName = 'database', collName = 'collection', defragOptions = { strategy: 'naturalWindow' };" -f </path/to/>onlineDefrag.js
 *    mongosh [connection options] --eval "var dbName = 'database', collName = 'collection', defragOptions = { strategy: 'quantile' };" -f </path/to/>onlineDefrag.js
 *    mongosh [connection options] --eval "var dbName = 'database', collName = 'collection', defragOptions = { strategy: 'shapeQuantile' };" -f </path/to/>onlineDefrag.js
 *
 *  We use 'var' to interoperate with mongosh's sloppy mode
 */

/*
 *  Load helper mdblib.js (https://github.com/tap1r/mongodb-scripts/blob/master/src/mdblib.js)
 *  Save libs to the $MDBLIB or other valid search path
 */

(() => { // User-facing comments are in the header. Mechanics live on the functions below. mongosh only; top-level await on this IIFE is a rewriter SyntaxError.
   const __script = { "name": "onlineDefrag.js", "version": "1.8.0" };
   if (typeof __lib === 'undefined') {
      /*
       *  Load helper library mdblib.js
       */
      let __lib = { "name": "mdblib.js", "paths": null, "path": null };
      __lib.paths = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
      __lib.path = `${__lib.paths.find(path => fs.existsSync(`${path}/${__lib.name}`))}/${__lib.name}`;
      load(__lib.path);
   }
   let __comment = `#### Running script ${__script.name} v${__script.version}`;
   __comment += ` with ${__lib.name} v${__lib.version}`;
   __comment += ` on shell v${version()}`;
   function isOnlineDefragCliFile() {
      /*
       *  mongosh --file/-f (or positional *.js) targeting this script.
       *  load() from a REPL or another --file is quiet. mdblib still loads.
       */
      const argv = (typeof process !== 'undefined' && Array.isArray(process.argv)) ? process.argv : [];
      const files = [];
      for (let i = 2; i < argv.length; i++) {
         const a = String(argv[i]);
         if (a === '-f' || a === '--file') {
            if (i + 1 < argv.length) files.push(argv[++i]);
            continue;
         }
         if (a.startsWith('--file=')) {
            files.push(a.slice(7));
            continue;
         }
         if (a === '--eval') { i++; continue; }
         if (a.startsWith('--eval=') || a.startsWith('-')) continue;
         if (/\.(js|mongodb)$/i.test(a)) files.push(a);
      }
      return files.some(f => /(^|[\\/])onlineDefrag\.js$/i.test(String(f)));
   }
   if (isOnlineDefragCliFile()) console.log(`\n\n[yellow]${__comment}[/]\n`);
})();

(async() => {
   // --- options ---
   const nsDb = typeof dbName === 'undefined' ? 'database' : dbName;
   const nsColl = typeof collName === 'undefined' ? 'collection' : collName;
   const namespace = db.getSiblingDB(nsDb).getCollection(nsColl);

   // Caller: var defragOptions = { ... } (--eval or REPL). Do not declare
   // dbName/collName/defragOptions here — IIFE const would shadow the overlay.
   const userOptions = typeof defragOptions === 'undefined' ? {} : defragOptions;

   const STRATEGIES = ['naturalReplay', 'naturalWindow', 'quantile', 'shapeQuantile'];

   function normalizeOptions(raw) {
      const o = (raw && typeof raw === 'object') ? raw : {};
      const strategy = o.strategy == null || o.strategy === '' ? 'naturalReplay' : o.strategy;
      const naturalDir = Number(o.naturalDir) < 0 ? -1 : 1;
      if (STRATEGIES.indexOf(strategy) < 0) {
         throw new Error(`unknown defragOptions.strategy "${o.strategy}" (use ${STRATEGIES.join('|')})`);
      }
      const writeConcurrency = Number(o.writeConcurrency) > 0 ? Math.ceil(o.writeConcurrency) : 8;
      const replayIn = o.replay;
      const replay = replayIn === 'never' ? 'never'
                   : (replayIn === 'always' ? 'always' : 'onExtend');
      const coverPassesOpt = Number(o.passes) > 0 ? Math.ceil(o.passes) : 0;
      const updatesSoft = Number(o.updatesSoft) > 0 ? +o.updatesSoft : 0.07;
      const updatesHard = Number(o.updatesHard) > 0 ? +o.updatesHard : 0.08;
      const pageFillExplicit = Object.prototype.hasOwnProperty.call(o, 'pageFillRatio')
         && Number(o.pageFillRatio) > 0;
      const tfrOverride = Number(o.tfrOverride) > 0 ? Math.ceil(o.tfrOverride) : 0;
      const generationRatio = Number(o.generationRatio) > 0 ? +o.generationRatio : 0.2;
      const dirtyBudgetRatio = Number(o.dirtyBudgetRatio) > 0 ? +o.dirtyBudgetRatio : generationRatio;
      const reuseFloor = Number(o.reuseFloor) > 0 ? +o.reuseFloor : 0.2;
      const reclaimIn = o.reclaim;
      if (reclaimIn === 'compact') {
         throw new Error('defragOptions.reclaim "compact" is not in this script; use "tail" (default) or "none"');
      }
      const reclaim = reclaimIn === 'none' ? 'none' : 'tail';
      return Object.assign({}, o, {
         "strategy": strategy,
         "writeConcurrency": writeConcurrency,
         "replay": replay,
         "naturalDir": naturalDir,
         "coverPassesOpt": coverPassesOpt,
         "updatesSoft": updatesSoft,
         "updatesHard": updatesHard,
         "pageFillExplicit": pageFillExplicit,
         "tfrOverride": tfrOverride,
         "generationRatio": generationRatio,
         "dirtyBudgetRatio": dirtyBudgetRatio,
         "reuseFloor": reuseFloor,
         "reclaim": reclaim
      });
   }

   const {
      "strategy": strategy,
      "shuffleSampleSize": shuffleSampleSize,
      "pageFillRatio": pageFillRatio = 0.9,
      "pageFillExplicit": pageFillExplicit,
      "updatesSoft": updatesSoft,
      "updatesHard": updatesHard,
      "generationRatio": generationRatio,
      "dirtyBudgetRatio": dirtyBudgetRatioInit,
      "reuseFloor": reuseFloor,
      "reclaim": reclaim,
      "writeConcurrency": writeConcurrency,
      "tfrOverride": tfrOverride,
      "maxLagSeconds": maxLagSeconds = 10,
      "checkpointTimeoutMs": checkpointTimeoutMs,
      "naturalDir": naturalDir,
      "replay": replay,
      "coverPassesOpt": coverPassesOpt,
      "updateDelayMs": updateDelayMs = 0
   } = normalizeOptions(userOptions);

   let dirtyBudgetRatio = dirtyBudgetRatioInit;
   const dirtyBudgetMin = 0.05;
   const dirtyBudgetMax = 1;
   const dirtyBudgetAdd = 0.02;
   const dirtyBudgetMd = 0.5;
   const densityPlateauEps = 0.005;
   const densityPlateauN = 2;

   function coverPassCount(defaultN = 1) {
      return coverPassesOpt > 0 ? coverPassesOpt : defaultN;
   }

   // mdblib $collStats for the target namespace (indexes stripped).
   async function collSnapshot() {
      const { indexes, ...stats } = await $collStats(nsDb, nsColl) || {};
      return stats;
   }

   const ckptPollMs = 250;
   const statsPollMs = 1000;
   const statsSettleTimeoutMs = 15000;
   const dirtyPollMs = 250;
   const lagPollMs = 250;

   // $sample random-cursor path: n>100 and size <5% of n. Otherwise COLLSCAN,
   // attach a random key, sort. Atlas M0/Flex ignore allowDiskUse and cap
   // in-memory sorts at 32MiB, so calibrate/$sample stay under 5% of n.
   function randomCursorSampleCap(nObjs) {
      const n = Math.max(0, Math.floor(Number(nObjs) || 0));
      if (n <= 100) return n;
      return Math.max(1, Math.floor(n * 0.049));
   }

   function aggOpts(comment, extra = {}) {
      return {
         "allowDiskUse": true,
         "readConcern": { "level": "local" },
         "comment": comment,
         ...extra
      };
   }

   function bsonProjectStage() {
      return { "$project": { "bson": { "$ifNull": [{ "$bsonSize": "$$ROOT" }, 0] } } };
   }

   function scanOpts(comment, hint) {
      return aggOpts(comment, {
         "hint": hint,
         "allowDiskUse": true,
         "cursor": { "batchSize": 256 }
      });
   }

   async function* aggDocs(pipeline, opts) {
      const cursor = namespace.aggregate(pipeline, opts);
      try {
         for await (const doc of cursor) yield doc;
      } finally {
         try { cursor.close(); } catch(_) { /* exhausted or already closed */ }
      }
   }

   function liveBytes(stats = {}) {
      const sz = Number(stats.storageSize) > 0 ? +stats.storageSize : 0;
      const Rraw = +stats.freeStorageSize;
      const R = Number.isFinite(Rraw) && Rraw > 0 ? Rraw : 0;
      return Math.max(0, sz - R);
   }

   // nPages = live/32KiB (compressed file bytes over uncompressed leaf_page_max).
   function pageStats(stats = {}) {
      const {
         objects: documentCount,
         dataPageSize: leafPageSize
      } = stats;
      const live = liveBytes(stats);
      const dataPageSize = Number(leafPageSize) > 0 ? leafPageSize : 32 * 1024;
      const nPages = Math.max(1, Math.ceil(live / dataPageSize));
      const pageFillActual = Math.max(1, Math.ceil((documentCount || 0) / nPages));
      return {
         "pageFillActual": pageFillActual,
         "documentCount": documentCount,
         "nPages": nPages,
         "dataPageSize": dataPageSize
      };
   }

   function nDocsFrom(snap) {
      return snap.objects || pageStats(snap).documentCount || 0;
   }

   const updatePipeline = [{ "$unset": "_id" }]; // leverages SERVER-36405
   const updateManyOpts = {
      "upsert": false, // must only update existing documents
      "hint": { "_id": 1 }, // must force hint to avoid $expr collscan
      "comment": "online compacting updates"
   };
   let txnFailed = 0;

   // --- rewrite / txn ---
   // Sole source-collection writer: updateMany + $unset _id in a txn.
   // No retry — competing writes take preference and still move RecordIds.
   async function rewriteFilter(filter, { expect } = {}) {
      if (Number(updateDelayMs) > 0) await delay(updateDelayMs);
      const session = db.getMongo().startSession({
         "readPreference": { "mode": "primary" },
         "causalConsistency": true
      });
      const coll = session.getDatabase(nsDb).getCollection(nsColl);
      try {
         session.startTransaction({
            "readConcern": { "level": "local" },
            "writeConcern": { "w": "majority", "j": true }
         });
         const { modifiedCount } = await coll.updateMany(filter, updatePipeline, updateManyOpts);
         await session.commitTransaction();
         if (expect != null && modifiedCount !== expect) {
            console.log(`\tmodifiedCount: ${modifiedCount}`);
         }
      } catch(e) {
         txnFailed++;
         try { await session.abortTransaction(); } catch(_) { /* already aborted */ }
         console.log(`\ttxn failed (${txnFailed}):`, e.errmsg || e.message || String(e));
      } finally {
         await session.endSession();
      }
   }

   function rewriteIds(ids, opts) {
      // Halloween: $unset _id assigns a new RecordId; a $natural/collscan can
      // see the doc again. Identify by frozen _id list + hint _id:1 (id does
      // not change). Never rescan $natural for a replay.
      return rewriteFilter({ "_id": { "$in": ids } }, opts);
   }

   function makeWritePool() {
      let inflight = [];
      return {
         async drain() {
            if (!inflight.length) return;
            await Promise.allSettled(inflight);
            inflight = [];
         },
         async enqueue(p, cap) {
            inflight.push(p);
            while (inflight.length >= cap) await inflight.shift();
         }
      };
   }

   function dirtyTune() {
      const base = Number(updatesSoft) > 0 ? +updatesSoft : 0.07;
      const hard = Number(updatesHard) > 0 ? +updatesHard : 0.08;
      return { "base": base, "soft": base, "hard": hard };
   }

   function wtCache() {
      const cache = serverStatus({ "wiredTiger": true }).wiredTiger?.cache;
      if (!cache) return null;
      const max = +cache['maximum bytes configured'];
      if (!(max > 0)) return null;
      return {
         "max": max,
         "updates": +cache['bytes allocated for updates'] || 0
      };
   }

   function cacheUpdatesUtil() {
      const c = wtCache();
      return c ? c.updates / c.max : null;
   }

   function applyDirtyOvershoot(u, tune) {
      if (u == null) return;
      const over = Math.max(0, u - tune.hard);
      const prev = tune.soft;
      tune.soft = Math.max(0, tune.base - over);
      if (tune.soft !== prev) {
         console.log(`updates ${(u * 100).toFixed(2)}% hard ${(tune.hard * 100).toFixed(2)}%; soft ${(prev * 100).toFixed(2)}% -> ${(tune.soft * 100).toFixed(2)}%`);
      }
   }

   function aimdIncrease(reason) {
      const prev = dirtyBudgetRatio;
      dirtyBudgetRatio = Math.min(dirtyBudgetMax, dirtyBudgetRatio + dirtyBudgetAdd);
      if (dirtyBudgetRatio !== prev) {
         console.log(`dirtyBudgetRatio ${prev.toFixed(3)} -> ${dirtyBudgetRatio.toFixed(3)} (+AIMD ${reason})`);
      }
   }

   function aimdDecrease(reason) {
      const prev = dirtyBudgetRatio;
      dirtyBudgetRatio = Math.max(dirtyBudgetMin, dirtyBudgetRatio * dirtyBudgetMd);
      if (dirtyBudgetRatio !== prev) {
         console.log(`dirtyBudgetRatio ${prev.toFixed(3)} -> ${dirtyBudgetRatio.toFixed(3)} (*AIMD ${reason})`);
      }
   }

   // waitForDirtyUnder / writeGate: --- waits ---

   function estimateRewriteBytes(nDocs, packed) {
      // On-disk bytes after block compression, from the packed sample:
      // n * avgObjSize (BSON) / (dataSize / live). Do not debit uncompressed
      // 32KiB leaves — freeStorageSize is compressed block-manager units.
      const avg = +packed?.avgObjSize > 0 ? +packed.avgObjSize : 256;
      const compression = Number(packed?.compression) > 0 ? +packed.compression : 1;
      return nDocs * avg / Math.max(compression, 0.01);
   }

   // --- generation ---
   function generationCap(snap, cal, allowExtend = false) {
      // Density: dirtyBudgetRatio × R, never > R. Reclaim tail (allowExtend):
      // R + one dest leaf so WT must allocate at EOF, then replay.
      const fractional = Number(dirtyBudgetRatio) > 0 ? +dirtyBudgetRatio : 0.2;
      const Rraw = +snap?.freeStorageSize;
      const R = Number.isFinite(Rraw) && Rraw > 0 ? Rraw : 0;
      const sz = +snap?.storageSize;
      const storageSize = Number.isFinite(sz) && sz > 0 ? sz : 0;
      const live = liveBytes(snap);
      const G = storageSize > 0 ? R / storageSize : 0;
      const leaf = Number(cal?.ps?.dataPageSize) > 0 ? +cal.ps.dataPageSize
                 : (Number(cal?.leaf) > 0 ? +cal.leaf : 32 * 1024);
      const C = Math.max(Number(cal?.compression) > 0 ? +cal.compression : 1, 0.01);
      const minPage = leaf / C;
      const base = R > 0 ? Math.max(minPage, fractional * R) : 0;
      const cap = allowExtend ? (R + minPage) : base;
      return {
         "fractional": fractional, "R": R, "G": G, "live": live, "cap": cap,
         "storageSize": storageSize, "leaf": leaf, "compression": C,
         "minPage": minPage, "units": "compressed", "allowExtend": !!allowExtend
      };
   }

   function formatGeneration(b) {
      const pctR = b.R > 0 ? (100 * b.cap / b.R).toFixed(0) : 'n/a';
      const ext = b.allowExtend ? ', EOF extend' : '';
      return `reusable=${b.R} (G=${(100 * b.G).toFixed(1)}% of storageSize) cap=${Math.round(b.cap)} (${pctR}% of R${ext}, ${b.units})`;
   }

   function makeGeneration(snap, cal, allowExtend = false) {
      const account = Object.assign({ "used": 0 }, generationCap(snap, cal, allowExtend));
      account.allowExtend = !!allowExtend;
      account.apply = b => {
         account.fractional = b.fractional;
         account.R = b.R;
         account.G = b.G;
         account.live = b.live;
         account.cap = b.cap;
         account.storageSize = b.storageSize;
         account.leaf = b.leaf;
         account.compression = b.compression;
         account.minPage = b.minPage;
         account.units = b.units;
         account.allowExtend = !!b.allowExtend;
         account.used = 0;
      };
      account.refresh = async s => account.apply(generationCap(s || await collSnapshot(), cal, account.allowExtend));
      account.debit = n => { account.used += n; };
      account.remaining = () => Math.max(0, account.cap - account.used);
      account.wouldExceed = n => account.cap > 0 && account.used > 0 && account.used + n > account.cap;
      account.settle = async() => {
         const waited = await waitForCheckpoint({ "settle": true });
         if (!waited.available && !waited.completed) await delay(statsPollMs);
         await waitForReplLag();
         await account.refresh();
         console.log(`generation settle ${formatGeneration(account)}`);
      };
      return account;
   }

   function autotunePageFillRatio(ps, compression, avgObjSize) {
      // Omit pageFillRatio to use this; set the knob to pin. TFR × avg / C / leaf
      // from the packed sample's settled $collStats, clamped to WT split_pct.
      const leaf = Number(ps?.dataPageSize) > 0 ? +ps.dataPageSize : 32 * 1024;
      const tfr = Number(ps?.pageFillActual) > 0 ? +ps.pageFillActual : 0;
      const C = Math.max(Number(compression) > 0 ? +compression : 1, 0.01);
      const avg = Number(avgObjSize) > 0 ? +avgObjSize : 256;
      if (!(tfr > 1) || !(ps.nPages > 1)) return 0.9;
      const observed = (tfr * avg) / (C * leaf);
      if (!(observed > 0)) return 0.9;
      return Math.min(0.95, Math.max(0.5, observed));
   }

   function packedPageBudget(cal) {
      // First-fit fill: Σ ($bsonSize / C_mode) ≤ floor(pageFillRatio × leaf).
      // C_mode from calibrate size-band temps, else global dataSize/live.
      const leaf = cal?.ps?.dataPageSize || 32 * 1024;
      const fillRatio = Number(cal?.pageFillRatio) > 0 ? +cal.pageFillRatio
                      : (Number(pageFillRatio) > 0 ? +pageFillRatio : 0.9);
      const compression = Number(cal?.compression) > 0 ? +cal.compression : 1;
      const packedBudget = Math.max(1, Math.floor(fillRatio * leaf));
      const bsonCap = packedBudget * Math.max(compression, 0.01);
      return { "leaf": leaf, "fillRatio": fillRatio, "compression": compression, "packedBudget": packedBudget, "bsonCap": bsonCap };
   }

   function batchAllocBytes(b, leaf, fillRatio, compression) {
      // Dest on-disk vs freeStorageSize (compressed block-manager bytes).
      // WT splits on uncompressed fillRatio×leaf images; those pages then
      // compress by C. Debiting nPages×leaf (uncompressed) against R made
      // the generation cap ~C/pageFill too small, so collStats reusable %
      // sat ~that much above generationRatio.
      const leafB = Number(leaf) > 0 ? +leaf : 32 * 1024;
      const fill = Math.max(1, (Number(fillRatio) > 0 ? +fillRatio : 0.9) * leafB);
      const C = Math.max(Number(compression) > 0 ? +compression : 1, 0.01);
      const bson = Number(b?.bson) > 0 ? +b.bson
                 : (Number(b?.packed) > 0 ? +b.packed * C : fill);
      const nPages = Math.max(1, Math.ceil(bson / fill));
      return nPages * leafB / C;
   }

   function modeIndex(bson, cal) {
      // Classify by packed bytes (bson / global C). Packed > spill cap is jumbo (TFR=1).
      const modes = cal?.modes;
      if (!Array.isArray(modes) || modes.length < 2) return -1;
      const C0 = Number(cal?.compression) > 0 ? +cal.compression : 1;
      const packed = bson / Math.max(C0, 0.01);
      const cap = packedPageBudget(cal).packedBudget;
      if (packed > cap) return -1;
      for (let k = 0; k < modes.length; k++) {
         const m = modes[k];
         if (k === modes.length - 1) {
            if (packed >= m.min) return k;
         } else if (packed >= m.min && packed < m.max) return k;
      }
      return -1;
   }

   function modeCompression(bson, cal) {
      const fallback = Number(cal?.compression) > 0 ? +cal.compression : 1;
      const k = modeIndex(bson, cal);
      if (k < 0) return fallback;
      const C = Number(cal.modes[k].compression);
      return C > 0 ? C : fallback;
   }

   function packedOf(bson, cal) {
      return bson / Math.max(modeCompression(bson, cal), 0.01);
   }

   function firstFit(budget) {
      let cur = null;
      return {
         offer(packed, start) {
            let closed = null;
            if (cur && cur.n > 0 && cur.packed + packed > budget) {
               closed = cur;
               cur = null;
            }
            if (!cur) cur = (start || firstFit.emptyIds)();
            return closed;
         },
         add(bson, packed) {
            cur.n++;
            cur.bson += bson;
            cur.packed += packed;
            return cur;
         },
         flush() {
            const b = cur && cur.n ? cur : null;
            cur = null;
            return b;
         }
      };
   }
   firstFit.emptyIds = () => ({ "ids": [], "n": 0, "bson": 0, "packed": 0 });

   function shapeProjectStage() {
      return {
         "$project": {
            "bson": { "$ifNull": [{ "$bsonSize": "$$ROOT" }, 0] },
            "shape": {
               "$toHashedIndexKey": {
                  "$sortArray": {
                     "input": {
                        "$filter": {
                           "input": {
                              "$map": {
                                 "input": { "$objectToArray": "$$ROOT" },
                                 "as": "f",
                                 "in": "$$f.k"
                              }
                           },
                           "as": "k",
                           "cond": { "$ne": ["$$k", "_id"] }
                        }
                     },
                     "sortBy": 1
                  }
               }
            }
         }
      };
   }

   function keysSig(v) {
      if (v == null) return '';
      if (typeof v === 'object' && typeof v.toString === 'function') return String(v);
      return String(v);
   }

   function shapeCompression(sig, cal) {
      const fallback = Number(cal?.compression) > 0 ? +cal.compression : 1;
      const shapes = cal?.shapes;
      if (!Array.isArray(shapes) || !shapes.length) return fallback;
      for (let i = 0; i < shapes.length; i++) {
         if (shapes[i].sig === sig && Number(shapes[i].compression) > 0) return +shapes[i].compression;
      }
      return fallback;
   }

   // --- curators ---
   function logCurator(kind, cal, extra) {
      const b = packedPageBudget(cal);
      console.log(`${kind} curator: ${extra} packedBudget=${b.packedBudget} bsonCap≈${Math.round(b.bsonCap)} leaf=${b.leaf} pageFillRatio=${b.fillRatio} compression=${b.compression.toFixed(3)}`);
      return b;
   }

   async function* naturalPackedBatches(cal, maxDocs, naturalDir = -1) {
      // Record-store cover in $natural order; $limit then $bsonSize on the
      // server. Yield a first-fit $in when packedBudget fills. $limit maxDocs
      // excludes inserts appended during the scan (Halloween).
      const { packedBudget } = packedPageBudget(cal);
      const dir = Number(naturalDir) >= 0 ? 1 : -1;
      const pipeline = [
         { "$limit": Math.max(1, maxDocs) },
         bsonProjectStage()
      ];
      const fit = firstFit(packedBudget);
      for await (const doc of aggDocs(pipeline, scanOpts(`natural ${dir} $bsonSize`, { "$natural": dir }))) {
         const bson = +doc.bson || 0;
         if (bson < 1) continue;
         const packed = packedOf(bson, cal);
         const closed = fit.offer(packed, firstFit.emptyIds);
         if (closed) yield closed;
         fit.add(bson, packed).ids.push(doc._id);
      }
      const last = fit.flush();
      if (last) yield last;
   }

   function startQuantileCurator(cal, maxDocs) {
      // Stream first-fit _id ranges while Σ ($bsonSize / C_mode) ≤ packedBudget.
      // $sort _id first (IXSCAN), then $limit, then $bsonSize.
      const { packedBudget } = packedPageBudget(cal);
      const nModes = Array.isArray(cal?.modes) ? cal.modes.length : 0;
      logCurator('quantile', cal, `first-fit modes=${nModes >= 2 ? nModes : 'unimodal'}`);
      return (async function*() {
         const pipeline = [
            { "$sort": { "_id": 1 } },
            { "$limit": Math.max(1, maxDocs) },
            bsonProjectStage()
         ];
         const fit = firstFit(packedBudget);
         const emit = (row) => ({
            "range": { "$gte": row.min, "$lte": row.max },
            "n": row.n, "packed": row.packed, "bson": row.bson
         });
         for await (const doc of aggDocs(pipeline, scanOpts("quantile first-fit packed ranges", { "_id": 1 }))) {
            const bson = +doc.bson || 0;
            const packed = packedOf(bson, cal);
            const closed = fit.offer(packed, () => ({ "min": doc._id, "max": doc._id, "n": 0, "bson": 0, "packed": 0 }));
            if (closed) yield emit(closed);
            const cur = fit.add(bson, packed);
            cur.max = doc._id;
         }
         const last = fit.flush();
         if (last) yield emit(last);
      })();
   }

   // strategy 'shapeQuantile': first-fit packed $in per server-side hash of
   // sorted top-level keys ($toHashedIndexKey). Client sees {_id, bson, shape}.
   function startShapeQuantileCurator(cal, maxDocs) {
      const { packedBudget } = packedPageBudget(cal);
      const nShapes = Array.isArray(cal?.shapes) ? cal.shapes.length : 0;
      logCurator('shapeQuantile', cal, `first-fit shapes=${nShapes || 'unmeasured'}`);
      return (async function*() {
         const fits = new Map();
         const pending = [];
         const fitFor = (sig) => {
            let f = fits.get(sig);
            if (!f) {
               f = firstFit(packedBudget);
               fits.set(sig, f);
            }
            return f;
         };
         const emit = b => ({ "ids": b.ids, "n": b.n, "packed": b.packed, "bson": b.bson, "shape": b.sig });
         for await (const doc of aggDocs([
            { "$limit": Math.max(1, maxDocs) },
            shapeProjectStage()
         ], scanOpts("shapeQuantile $bsonSize $toHashedIndexKey", { "_id": 1 }))) {
            const sig = keysSig(doc.shape);
            const bson = +doc.bson || 0;
            const packed = bson / Math.max(shapeCompression(sig, cal), 0.01);
            const fit = fitFor(sig);
            const closed = fit.offer(packed, () => Object.assign(firstFit.emptyIds(), { "sig": sig }));
            if (closed) pending.push(closed);
            fit.add(bson, packed).ids.push(doc._id);
            while (pending.length) yield emit(pending.shift());
         }
         for (const fit of fits.values()) {
            const last = fit.flush();
            if (last) yield emit(last);
         }
      })();
   }

   // --- waits ---
   function wtCheckpoint() {
      // WT-11171: v8+ wiredTiger.checkpoint; v7 wiredTiger.transaction.
      // mongos / Atlas M0/Flex / non-WT: no wiredTiger section.
      const { wiredTiger } = serverStatus({ "wiredTiger": true });
      if (wiredTiger == null) {
         return { "available": false, "running": false, "minTimeMS": null, "recentTimeMS": null };
      }
      const v8 = wiredTiger.checkpoint;
      const v7 = wiredTiger.transaction;
      return {
         "available": true,
         "running": (v8?.['progress state'] > 0) || (v7?.['transaction checkpoint currently running'] === 1),
         "minTimeMS": v8?.['min time (msecs)'] ?? v7?.['transaction checkpoint min time (msecs)'] ?? null,
         "recentTimeMS": v8?.['most recent time (msecs)'] ?? v7?.['transaction checkpoint most recent time (msecs)'] ?? null
      };
   }

   async function delay(ms) {
      await new Promise(resolve => setTimeout(resolve, ms));
   }

   // Pause while updates-allocated % ≥ soft; hard overshoot lowers the soft floor.
   async function waitForDirtyUnder(tune) {
      let u = cacheUpdatesUtil();
      if (u == null) return;
      applyDirtyOvershoot(u, tune);
      if (u < tune.soft) return;
      console.log(`updates ${(u * 100).toFixed(2)}% >= soft ${(tune.soft * 100).toFixed(2)}%, pausing`);
      while ((u = cacheUpdatesUtil()) != null) {
         applyDirtyOvershoot(u, tune);
         if (u < tune.soft) break;
         await delay(dirtyPollMs);
      }
      console.log(`updates ${((u || 0) * 100).toFixed(2)}% (soft ${(tune.soft * 100).toFixed(2)}%), resuming`);
   }

   async function writeGate(tune, onReady) {
      for (;;) {
         await waitForDirtyUnder(tune);
         await waitForReplLag({ "abortIfCheckpoint": true });
         const waited = await waitForCheckpoint();
         const ckpt = wtCheckpoint();
         if (ckpt.available && ckpt.running) continue;
         if (typeof onReady === 'function') await onReady(waited);
         return waited;
      }
   }

   let lagSample = { "at": 0, "value": null };

   function timestampSec(ts) {
      if (ts == null) return null;
      if (typeof ts.t === 'number') return ts.t;
      if (ts.t != null && ts.i != null) return Number(ts.t);
      return null;
   }

   function replLag(fresh = false) {
      // Seconds the commit point / secondaries trail this node's applied optime.
      // Do not use optimeDate min/max (heartbeat alignment → false 0).
      if (!fresh && lagSample.value && Date.now() - lagSample.at < 1000) return lagSample.value;
      let value;
      try {
         const st = db.adminCommand({ "replSetGetStatus": 1 });
         let lag = 0, n = 0;
         const applied = timestampSec(st.optimes?.appliedOpTime?.ts ?? st.optimes?.writtenOpTime?.ts);
         const committed = timestampSec(st.optimes?.lastCommittedOpTime?.ts);
         if (applied != null && committed != null) {
            n++;
            lag = Math.max(lag, applied - committed);
         }
         const members = st.members || [];
         const now = st.date ? +new Date(st.date) : Date.now();
         const primary = members.find(m => m.health && m.stateStr === 'PRIMARY');
         const p = timestampSec(primary?.optime?.ts ?? primary?.optime) ?? (primary?.optimeDate != null ? +new Date(primary.optimeDate) / 1000 : null);
         if (p != null) {
            for (const m of members) {
               if (!m.health || m.stateStr !== 'SECONDARY') continue;
               if (m.lastHeartbeat && now - +new Date(m.lastHeartbeat) > 4000) continue;
               const s = timestampSec(m.optime?.ts ?? m.optime) ?? (m.optimeDate != null ? +new Date(m.optimeDate) / 1000 : null);
               if (s == null) continue;
               n++;
               lag = Math.max(lag, p - s);
            }
         }
         if (n) value = { "available": true, "lagSeconds": Math.max(0, lag), "source": "replSetGetStatus" };
      } catch(_) { /* M0/Flex / unauthorized */ }
      if (!value) {
         const { lastWrite } = serverStatus({ "repl": true }).repl || {};
         const last = lastWrite?.lastWriteDate;
         const maj = lastWrite?.majorityWriteDate;
         value = (last == null || maj == null)
               ? { "available": false, "lagSeconds": 0, "source": null }
               : {
                  "available": true,
                  "lagSeconds": Math.max(0, (new Date(last) - new Date(maj)) / 1000),
                  "source": "lastWrite"
               };
      }
      lagSample = { "at": Date.now(), "value": value };
      return value;
   }

   let lagSkipLogged = false;
   // Throttle when repl lag exceeds maxLagSeconds (rs.status, else lastWrite vs majority).
   async function waitForReplLag({ abortIfCheckpoint = false } = {}) {
      const cap = Number(maxLagSeconds) > 0 ? +maxLagSeconds : 10;
      let { available, lagSeconds, source } = replLag();
      if (!available) {
         if (!lagSkipLogged) {
            console.log('repl lag metrics unavailable, skipping lag throttle');
            lagSkipLogged = true;
         }
         return;
      }
      if (lagSeconds <= cap) return;
      const timeoutMs = Number(checkpointTimeoutMs) > 0 ? +checkpointTimeoutMs : 120000;
      const deadline = Date.now() + timeoutMs;
      console.log(`repl lag ${lagSeconds.toFixed(1)}s via ${source} > ${cap}s, throttling...`);
      // Optime lag is not a wall-clock countdown: with writes paused, secondaries
      // can apply the backlog in one interval (14s → 0s). Wait at least (lag-cap)
      // before the first resume check, then poll every 1s.
      const minCoolMs = Math.max(lagPollMs, (lagSeconds - cap) * 1000);
      await delay(Math.min(minCoolMs, Math.max(1, deadline - Date.now())));
      do {
         if (abortIfCheckpoint && wtCheckpoint().running) {
            console.log('checkpoint running, ending lag throttle');
            return;
         }
         ({ available, lagSeconds, source } = replLag(true));
         if (!available) return;
         if (lagSeconds <= cap) break;
         console.log(`repl lag ${lagSeconds.toFixed(1)}s via ${source}, still throttling`);
         await delay(Math.min(lagPollMs, Math.max(1, deadline - Date.now())));
      } while (lagSeconds > cap && Date.now() < deadline);
      if (lagSeconds > cap) {
         console.log(`repl lag still ${lagSeconds.toFixed(1)}s after throttle timeout, continuing`);
      } else {
         console.log(`repl lag ${lagSeconds.toFixed(1)}s via ${source}, resuming`);
      }
   }

   let ckptSkipLogged = false, fsyncDeniedLogged = false;

   async function tryFsyncCheckpoint() {
      // Kick a WT checkpoint instead of waiting up to 60s for the periodic one.
      // Atlas M0/Flex / unauthorized: command fails; caller polls or waits.
      try {
         const r = await db.adminCommand({ "fsync": 1, "lock": false });
         return r == null || r.ok !== 0;
      } catch(e) {
         if (!fsyncDeniedLogged) {
            console.log(`checkpoint fsync unavailable, ${e.message || e}`);
            fsyncDeniedLogged = true;
         }
         return false;
      }
   }

   async function waitForPackedStats(tmpDbName, tmpName) {
      // M0 proxy for a checkpoint: poll $collStats until storageSize is stable.
      const timeoutMs = Number(checkpointTimeoutMs) > 0
                      ? Math.min(+checkpointTimeoutMs, statsSettleTimeoutMs)
                      : statsSettleTimeoutMs;
      const deadline = Date.now() + timeoutMs;
      let packed = await $collStats(tmpDbName, tmpName) || {};
      let prevSz = packed.storageSize, stable = 0;
      console.log(`calibrate poll nPages=${pageStats(packed).nPages} storageSize=${packed.storageSize} objects=${packed.objects}`);
      while (Date.now() < deadline) {
         await delay(statsPollMs);
         packed = await $collStats(tmpDbName, tmpName) || {};
         const nPages = pageStats(packed).nPages;
         console.log(`calibrate poll nPages=${nPages} storageSize=${packed.storageSize} objects=${packed.objects}`);
         if (packed.storageSize === prevSz) {
            stable++;
            if (nPages > 1 || stable >= 2) return packed;
         } else stable = 0;
         prevSz = packed.storageSize;
      }
      return packed;
   }

   async function waitForCheckpoint({ settle = false } = {}) {
      // Do not start writes during a WT checkpoint.
      // settle=false: wait only while a checkpoint is already running.
      // settle=true: fsync if allowed, else wait for a falling edge so
      // block-manager reusable bytes are visible in collStats.
      // Returns { available, running, completed } — completed is a falling edge
      // this call observed (or fsync). Callers may collSnapshot() then.
      let { available, running, minTimeMS, recentTimeMS } = wtCheckpoint();
      if (settle && await tryFsyncCheckpoint()) {
         ({ available, running } = wtCheckpoint());
         if (!running) {
            console.log('checkpoint fsync completed');
            return { "available": available, "running": false, "completed": true, "fsync": true };
         }
         console.log('checkpoint fsync issued, waiting to complete...');
      }
      if (!available) {
         if (!ckptSkipLogged) {
            console.log('checkpoint metrics unavailable (no wiredTiger in serverStatus), skipping wait');
            ckptSkipLogged = true;
         }
         return { "available": false, "running": false, "completed": false };
      }
      if (!settle && !running) return { "available": true, "running": false, "completed": false };
      const pollMs = Math.min(ckptPollMs, Math.max(50, Math.ceil(0.9 * (minTimeMS || ckptPollMs))));
      const timeoutMs = Number(checkpointTimeoutMs) > 0
                      ? +checkpointTimeoutMs
                      : Math.max(120000, 2 * (recentTimeMS || minTimeMS || 0));
      const deadline = Date.now() + timeoutMs;
      if (running) {
         console.log(`checkpoint running, waiting to complete (timeout ${timeoutMs}ms)...`);
      } else {
         console.log(`waiting for checkpoint to start and complete (settled stats, timeout ${timeoutMs}ms)...`);
      }
      let completed = false;
      do {
         const wasRunning = running;
         await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
         ({ running } = wtCheckpoint());
         if (wasRunning && !running) completed = true;
      } while ((running || (settle && !completed)) && Date.now() < deadline);
      console.log(completed ? 'checkpoint completed' : 'checkpoint wait timed out, continuing');
      return { "available": true, "running": running, "completed": completed };
   }

   // Packed-sample temps live in __tmpdb_for_collection_stats so we do not
   // create collections in the source db (may lack createCollection). Names
   // are <sourceDb>.<sourceColl>_<oid> (dots allowed; no $). Needs readWrite
   // on that tmp db.
   // --- calibrate ---
   const tmpStatsDbName = '__tmpdb_for_collection_stats';
   function tmpStatsDb() {
      return db.getSiblingDB(tmpStatsDbName);
   }

   function tmpSamplePrefix() {
      return `${nsDb}.${nsColl}`;
   }

   function isTmpSampleName(name) {
      const prefix = tmpSamplePrefix();
      return typeof name === 'string' && (name === prefix || name.startsWith(prefix + '_'));
   }

   function tmpOidHex() {
      const oid = new ObjectId();
      return typeof oid.toHexString === 'function'
           ? oid.toHexString()
           : String(oid).replace(/[^a-f0-9]/gi, '').slice(-24);
   }

   function createPackedTemp(tmpDb, suffix, compressor) {
      const name = `${tmpSamplePrefix()}_${suffix}_${tmpOidHex()}`;
      try {
         tmpDb.createCollection(name, {
            "storageEngine": { "wiredTiger": { "configString": `block_compressor=${compressor}` } }
         });
      } catch(_) {
         tmpDb.createCollection(name);
      }
      return name;
   }

   async function packedTempStats(name, fallbackC) {
      const packed = await $collStats(tmpStatsDbName, name) || {};
      const { indexes, ...stats } = packed;
      const ps = pageStats(stats);
      const live = liveBytes(stats);
      const C = live > 0 && (stats.dataSize || 0) > 0 ? stats.dataSize / live : fallbackC;
      return {
         "compression": Number(C) > 0 ? C : fallbackC,
         "tfr": ps.pageFillActual,
         "avgObjSize": stats.avgObjSize,
         "objects": ps.documentCount,
         "ps": ps,
         "storageSize": stats.storageSize
      };
   }

   function walkPackedTemp(tmpDb, name) {
      // Temp is already a sample; collscan to populate runtime WT btree/compression.
      const coll = tmpDb.getCollection(name);
      const cur = coll.find({}, { "_id": 1 }).hint({ "$natural": 1 });
      let n = 0;
      if (typeof cur.forEach === 'function') cur.forEach(() => { n++; });
      else for (const _ of cur) n++;
      return n;
   }

   function packedTempWt(tmpDbName, name) {
      const coll = db.getSiblingDB(tmpDbName).getCollection(name);
      const raw = coll.aggregate([
         { "$collStats": { "storageStats": { "scale": 1, "freeStorage": 1 } } }
      ]).toArray()[0];
      const wt = (raw && raw.storageStats && raw.storageStats.wiredTiger) || {};
      return { "compression": wt.compression || {}, "btree": wt.btree || {} };
   }

   function writeHistSplit(comp) {
      const total = +comp['pages written to disk'] || 0;
      if (total < 8) return { "split": false, "lt2": 0, "ge8": 0, "total": total };
      let lt2 = 0, ge8 = 0;
      for (const [k, v] of Object.entries(comp)) {
         const m = String(k).match(/pages written to disk with compression ratio (smaller|greater) than\s+(\d+)/);
         if (!m) continue;
         const n = +v || 0;
         if (m[1] === 'smaller' && +m[2] === 2) lt2 += n;
         if (m[1] === 'greater' || (m[1] === 'smaller' && +m[2] >= 8)) ge8 += n;
      }
      return {
         "split": (lt2 / total > 0.15) && (ge8 / total > 0.15),
         "lt2": lt2 / total,
         "ge8": ge8 / total,
         "total": total
      };
   }

   function tuneFromPackedWt(tmpDb, name, { objects, tfr, tunedFill, leaf }) {
      // Collscan the packed temp, then WT write-hist / too-small / real leaf count.
      // dataSize/live stays the C mean. Size/shape temps still own per-band C.
      let tfrOut = tfr, fillOut = tunedFill;
      try {
         const walked = walkPackedTemp(tmpDb, name);
         const { compression: comp, btree } = packedTempWt(tmpStatsDbName, name);
         const leafPages = +btree['row-store leaf pages'] || 0;
         const pagesWritten = +comp['pages written to disk'] || 0;
         const tooSmall = +comp['page written to disk was too small to compress']
                       || +comp['page written was too small to compress'] || 0;
         const maxLeafPrior = +comp['compressed page maximum leaf page size prior to compression ']
                           || +comp['compressed page maximum leaf page size prior to compression'] || 0;
         if (leafPages > 1 && objects > 0) {
            tfrOut = Math.max(1, Math.ceil(objects / leafPages));
            console.log(`calibrate WT: row-store leaf pages=${leafPages} TFR ${tfr} -> ${tfrOut} (collscan ${walked})`);
         } else {
            console.log(`calibrate WT: row-store leaf pages=${leafPages} TFR stays ${tfrOut} collscan=${walked}`);
         }
         const tooSmallFrac = pagesWritten > 0 ? tooSmall / pagesWritten : 0;
         if (tooSmallFrac > 0.05 && !pageFillExplicit) {
            const next = Math.max(0.5, fillOut * (1 - tooSmallFrac));
            console.log(`calibrate WT: too-small-to-compress ${tooSmall}/${pagesWritten} (${(100 * tooSmallFrac).toFixed(1)}%); pageFillRatio ${fillOut.toFixed(3)} -> ${next.toFixed(3)}`);
            fillOut = next;
         } else if (pagesWritten > 0) {
            console.log(`calibrate WT: too-small ${tooSmall}/${pagesWritten} written=${pagesWritten}`);
         }
         const hist = writeHistSplit(comp);
         if (hist.total > 0 && hist.split) {
            console.log(`calibrate WT: write-ratio hist split (lt2=${(100 * hist.lt2).toFixed(0)}% ge8=${(100 * hist.ge8).toFixed(0)}% of ${hist.total}); single C may be dishonest`);
         } else if (hist.total > 0) {
            console.log(`calibrate WT: write-ratio hist ok (lt2=${(100 * hist.lt2).toFixed(0)}% ge8=${(100 * hist.ge8).toFixed(0)}% of ${hist.total} writes)`);
         }
         if (maxLeafPrior > leaf * 1.5) {
            console.log(`calibrate WT: max leaf prior to compress=${maxLeafPrior} vs leaf=${leaf}; 32KiB dest alloc may under-debit`);
         }
      } catch(e) {
         console.log(`calibrate WT: unavailable, ${e.message || e}`);
      }
      return { "tfr": tfrOut, "tunedFill": fillOut };
   }

   async function settlePackedTemps(created, label) {
      const tag = label ? ` ${label}` : '';
      console.log(`calibrate${tag}: waiting for checkpoint before packed $collStats`);
      await waitForCheckpoint({ "settle": true });
      if (!wtCheckpoint().available && created[0]) {
         console.log(`M0: polling${tag} temps for packed $collStats`);
         await waitForPackedStats(tmpStatsDbName, created[0]);
      }
   }

   function mergeInto(srcColl, stages, intoName, comment, whenMatched = 'keepExisting') {
      srcColl.aggregate([
         ...stages,
         { "$merge": {
            "into": { "db": tmpStatsDbName, "coll": intoName },
            "whenMatched": whenMatched,
            "whenNotMatched": "insert"
         } }
      ], aggOpts(comment)).toArray();
   }

   function sampleMerge(srcColl, intoName, sampleN, nObjs, comment) {
      const cap = randomCursorSampleCap(nObjs);
      let remaining = Math.max(1, Math.ceil(+sampleN) || 1);
      if (nObjs > 0) remaining = Math.min(remaining, nObjs);
      if (nObjs > 100 && remaining > cap) {
         console.log(`calibrate: $sample ${remaining} is >=5% of ${nObjs}; ${Math.ceil(remaining / cap)} random-cursor draws of <=${cap}`);
      }
      while (remaining > 0) {
         const size = (nObjs > 100) ? Math.min(remaining, Math.max(1, cap)) : remaining;
         mergeInto(srcColl, [{ "$sample": { "size": size } }], intoName, comment, 'keepExisting');
         remaining -= size;
         if (nObjs <= 100) break;
      }
   }

   function dropTmpSample(tmpDb, name, reason = 'drop') {
      try {
         tmpDb.getCollection(name).drop();
         console.log(`${reason}: dropped ${tmpStatsDbName}.${name}`);
         return true;
      } catch(_) {
         return false;
      }
   }

   // Drop leftover temps for this source ns in __tmpdb_for_collection_stats.
   function preflightDropTmpSamples() {
      const tmpDb = tmpStatsDb();
      let names = [];
      try {
         names = tmpDb.getCollectionNames().filter(isTmpSampleName);
      } catch(e) {
         console.log(`preflight: list collections failed, ${e.message || e}`);
         return;
      }
      let n = 0;
      for (const name of names) {
         if (dropTmpSample(tmpDb, name, 'preflight')) n++;
      }
      if (n) console.log(`preflight: removed ${n} leftover sample collection(s) matching ${tmpSamplePrefix()}`);
      else console.log(`preflight: no leftover sample collections matching ${tmpSamplePrefix()}`);
   }

   const packedCalibBins = 24;

   function detectSizeModes(tmpDb, tmpName, compression, packedBudget) {
      // Packed (bson/C) equal-width bins on [0, pageFillRatio×32KiB]. Larger docs
      // spill to their own leaf (TFR=1) and are excluded from C-band hunt.
      const C = Math.max(Number(compression) > 0 ? +compression : 1, 0.01);
      const cap = Math.max(1, Math.floor(Number(packedBudget) > 0 ? +packedBudget : 0.9 * 32768));
      const nBins = packedCalibBins;
      const step = cap / nBins;
      const boundaries = [];
      for (let i = 0; i <= nBins; i++) {
         const v = Math.round(i * step);
         if (!boundaries.length || v > boundaries[boundaries.length - 1]) boundaries.push(v);
      }
      if (boundaries[boundaries.length - 1] <= cap) boundaries.push(cap + 1);
      if (boundaries.length < 2) return [];
      let facet = [];
      try {
         facet = tmpDb.getCollection(tmpName).aggregate([
            { "$project": {
               "packed": {
                  "$divide": [
                     { "$ifNull": [{ "$bsonSize": "$$ROOT" }, 0] },
                     C
                  ]
               }
            } },
            { "$facet": {
               "inLeaf": [
                  { "$match": { "packed": { "$lte": cap } } },
                  { "$bucket": {
                     "groupBy": "$packed",
                     "boundaries": boundaries,
                     "default": "overflow",
                     "output": { "n": { "$sum": 1 }, "avg": { "$avg": "$packed" } }
                  } }
               ],
               "jumbo": [
                  { "$match": { "packed": { "$gt": cap } } },
                  { "$count": "n" }
               ]
            } }
         ], aggOpts("calibrate packed-size histogram")).toArray();
      } catch(e) {
         console.log(`calibrate modes: histogram failed, ${e.message || e}`);
         return [];
      }
      const jumboN = facet[0]?.jumbo?.[0]?.n || 0;
      if (jumboN) console.log(`calibrate modes: jumbos n=${jumboN} packed>${cap} TFR=1 (own leaf, skip C bands)`);
      const bins = (facet[0]?.inLeaf || []).filter(b => b._id !== 'overflow');
      if (bins.length < 3) {
         console.log(`calibrate modes: unimodal (${bins.length} in-leaf bins, cap=${cap})`);
         return [];
      }
      const d = bins.map(b => (b.n || 0) / Math.max(step, 1));
      const peaks = [];
      for (let i = 0; i < bins.length; i++) {
         const prev = i > 0 ? d[i - 1] : 0;
         const next = i < bins.length - 1 ? d[i + 1] : 0;
         if ((bins[i].n || 0) >= 20 && d[i] >= prev && d[i] >= next) peaks.push(i);
      }
      const groups = [];
      for (const i of peaks) {
         if (groups.length && i <= groups[groups.length - 1].hi + 1) groups[groups.length - 1].hi = i;
         else groups.push({ "lo": i, "hi": i });
      }
      const densNote = bins.map((b, i) => `${Math.round(Number(b._id))}:${d[i].toFixed(2)}`).join(',');
      if (groups.length < 2) {
         console.log(`calibrate modes: unimodal (${bins.length} packed bins 0–${cap}, density-peaks=${groups.length}) ${densNote}`);
         return [];
      }
      const binHi = i => {
         const lo = Number(bins[i]._id);
         const nxt = i + 1 < bins.length ? Number(bins[i + 1]._id) : cap;
         return Number.isFinite(nxt) ? nxt : cap;
      };
      const modes = [];
      for (let g = 0; g < groups.length; g++) {
         const { lo, hi } = groups[g];
         let peakD = 0;
         for (let i = lo; i <= hi; i++) peakD = Math.max(peakD, d[i]);
         const prevHi = g > 0 ? groups[g - 1].hi : -1;
         const nextLo = g + 1 < groups.length ? groups[g + 1].lo : bins.length;
         let a = lo, b = hi;
         while (a - 1 > prevHi && d[a - 1] >= peakD * 0.25) a--;
         while (b + 1 < nextLo && d[b + 1] >= peakD * 0.25) b++;
         let n = 0, avgSum = 0;
         for (let i = a; i <= b; i++) {
            n += bins[i].n || 0;
            avgSum += (bins[i].avg || 0) * (bins[i].n || 0);
         }
         modes.push({
            "min": Number(bins[a]._id),
            "max": binHi(b),
            "n": n,
            "avg": n > 0 ? avgSum / n : 0
         });
      }
      const merged = [];
      for (const m of modes) {
         const p = merged[merged.length - 1];
         if (p && m.min < p.max) {
            const n2 = p.n + m.n;
            p.avg = n2 > 0 ? (p.avg * p.n + m.avg * m.n) / n2 : p.avg;
            p.n = n2;
            if (m.max > p.max) p.max = m.max;
            if (m.min < p.min) p.min = m.min;
         } else merged.push({ "min": m.min, "max": m.max, "n": m.n, "avg": m.avg });
      }
      if (merged.length < 2) {
         console.log(`calibrate modes: unimodal after merge (${modes.length} overlapping packed peaks)`);
         return [];
      }
      console.log(`calibrate modes: ${merged.length} packed bands (0–${cap}) ` + merged.map((m, k) => {
         const close = k === merged.length - 1 ? ']' : ')';
         return `[${Math.round(m.min)}, ${Math.round(m.max)}${close} n=${m.n} avg=${Math.round(m.avg)}`;
      }).join('; '));
      return merged;
   }

   async function measureModeCompression(tmpDb, srcName, modes, compressor, fallbackC) {
      const created = [];
      try {
         for (let k = 0; k < modes.length; k++) {
            const m = modes[k];
            const name = createPackedTemp(tmpDb, `m${k}`, compressor);
            created.push(name);
            const C0 = Math.max(Number(fallbackC) > 0 ? +fallbackC : 1, 0.01);
            const packedExpr = { "$divide": [{ "$ifNull": [{ "$bsonSize": "$$ROOT" }, 0] }, C0] };
            const bound = k === modes.length - 1
                        ? { "$lte": [packedExpr, m.max] }
                        : { "$lt": [packedExpr, m.max] };
            mergeInto(tmpDb.getCollection(srcName), [
               { "$match": { "$expr": { "$and": [
                  { "$gte": [packedExpr, m.min] },
                  bound
               ] } } }
            ], name, `${strategy} calibrate mode ${k} $merge`, 'replace');
         }
         await settlePackedTemps(created, 'modes');
         for (let k = 0; k < modes.length; k++) {
            Object.assign(modes[k], await packedTempStats(created[k], fallbackC));
            const close = k === modes.length - 1 ? ']' : ')';
            console.log(`calibrate mode ${k} packed=[${Math.round(modes[k].min)}, ${Math.round(modes[k].max)}${close} n=${modes[k].objects} C=${modes[k].compression.toFixed(3)} tfr=${modes[k].tfr} avgObjSize=${modes[k].avgObjSize}`);
         }
         return modes;
      } finally {
         for (const name of created) dropTmpSample(tmpDb, name, 'calibrate mode');
      }
   }

   function detectShapes(tmpDb, tmpName) {
      let rows = [];
      try {
         rows = tmpDb.getCollection(tmpName).aggregate([
            shapeProjectStage(),
            { "$group": { "_id": "$shape", "n": { "$sum": 1 }, "avg": { "$avg": "$bson" } } },
            { "$sort": { "n": -1 } }
         ], aggOpts("calibrate shape histogram")).toArray();
      } catch(e) {
         console.log(`calibrate shapes: histogram failed, ${e.message || e}`);
         return [];
      }
      const shapes = (rows || []).map(r => ({
         "hash": r._id,
         "sig": keysSig(r._id),
         "n": r.n || 0,
         "avg": r.avg || 0
      }));
      if (!shapes.length) {
         console.log('calibrate shapes: none');
         return [];
      }
      const shown = shapes.slice(0, 8).map(s => `h=${s.sig} n=${s.n} avg=${Math.round(s.avg)}`);
      console.log(`calibrate shapes: ${shapes.length}` + (shapes.length > 8 ? ` (top 8)` : '') + ' ' + shown.join('; '));
      return shapes;
   }

   async function measureShapeCompression(tmpDb, srcName, shapes, compressor, fallbackC) {
      const todo = shapes.slice(0, 12);
      const created = [];
      try {
         for (let k = 0; k < todo.length; k++) {
            const name = createPackedTemp(tmpDb, `s${k}`, compressor);
            created.push(name);
            mergeInto(tmpDb.getCollection(srcName), [
               { "$set": { "shape": shapeProjectStage().$project.shape } },
               { "$match": { "shape": todo[k].hash } },
               { "$unset": "shape" }
            ], name, `${strategy} calibrate shape ${k} $merge`, 'replace');
         }
         await settlePackedTemps(created, 'shapes');
         for (let k = 0; k < todo.length; k++) {
            Object.assign(todo[k], await packedTempStats(created[k], fallbackC));
            console.log(`calibrate shape ${k} h=${todo[k].sig} n=${todo[k].objects} C=${todo[k].compression.toFixed(3)} tfr=${todo[k].tfr} avgObjSize=${todo[k].avgObjSize}`);
         }
         return shapes;
      } finally {
         for (const name of created) dropTmpSample(tmpDb, name, 'calibrate shape');
      }
   }

   async function samplePacked() {
      const src = await collSnapshot();
      const fill = pageStats(src);
      const compressor = (src.compressor && src.compressor !== 'mixed') ? src.compressor : 'snappy';
      const avg = +src.avgObjSize > 0 ? +src.avgObjSize : 256;
      const leaf = fill.dataPageSize || 32 * 1024;
      if (avg >= leaf) {
         const live = liveBytes(src);
         const compression = live > 0 && (src.dataSize || 0) > 0 ? src.dataSize / live : 1;
         console.log(`calibrate: avgObjSize=${avg} >= leaf=${leaf}; TFR=1 skip sample and bin analysis`);
         return {
            "jumbo": true,
            "cal": {
               "tfr": 1, "compression": compression, "avgObjSize": avg, "ps": fill,
               "modes": [], "shapes": [],
               "pageFillRatio": pageFillExplicit ? +pageFillRatio : 0.9
            }
         };
      }
      const nBins = packedCalibBins;
      const packedCap = Math.max(1, Math.floor((Number(pageFillRatio) > 0 ? +pageFillRatio : 0.9) * leaf));
      const assumeC = 3;
      const minBson = 256;
      const packedMin = minBson / assumeC;
      const perLowBin = Math.max(20, Math.ceil(2 * packedCap / packedMin));
      const sampleNeed = nBins * perLowBin;
      const nObjs = src.objects || 0;
      const sampleN = Math.min(nObjs, Number(shuffleSampleSize) > 0
         ? Math.ceil(+shuffleSampleSize)
         : sampleNeed);
      if (sampleN < 1) throw new Error(`${strategy}: empty namespace, cannot calibrate TFR`);
      const tmpDb = tmpStatsDb();
      const tmpName = createPackedTemp(tmpDb, 'c', compressor);
      console.log(`${strategy} calibrate: $sample ${sampleN} (${nBins} packed bins × ${perLowBin} docs; 2 leaves at bson>=${minBson} C=${assumeC}) compressor=${compressor} -> ${tmpStatsDbName}.${tmpName}`);
      console.log(`calibrate collection created: ${tmpStatsDbName}.${tmpName}`);
      let measured;
      try {
         sampleMerge(namespace, tmpName, sampleN, nObjs, `${strategy} calibrate $merge`);
         await settlePackedTemps([tmpName], '');
         measured = await packedTempStats(tmpName, 1);
      } catch(e) {
         dropTmpSample(tmpDb, tmpName, 'calibrate');
         throw e;
      }
      const ps = measured.ps;
      const compression = measured.compression;
      let tfr = Math.max(1, ps.pageFillActual);
      let tunedFill = pageFillExplicit
                    ? +pageFillRatio
                    : autotunePageFillRatio(ps, compression, measured.avgObjSize);
      const leafFill = Math.max(1, Math.ceil((tunedFill * (ps.dataPageSize || leaf) * compression) / (measured.avgObjSize > 0 ? measured.avgObjSize : avg)));
      if (ps.nPages <= 1) {
         tfr = leafFill;
         console.log(`packed nPages=${ps.nPages} (unsettled or tiny file); TFR from leaf fill = ${tfr}`);
      }
      const wtTune = tuneFromPackedWt(tmpDb, tmpName, {
         "objects": measured.objects || ps.documentCount,
         "tfr": tfr,
         "tunedFill": tunedFill,
         "leaf": ps.dataPageSize || leaf
      });
      tfr = wtTune.tfr;
      tunedFill = wtTune.tunedFill;
      console.log(`calibrated TFR=${tfr} (packedFill) compression=${compression.toFixed(3)} pageFillRatio=${tunedFill.toFixed(3)}${pageFillExplicit ? ' (pinned)' : ' (packed sample)'} packedFill=${ps.pageFillActual} packedPages=${ps.nPages} objects=${ps.documentCount} avgObjSize=${measured.avgObjSize} storageSize=${measured.storageSize}`);
      return {
         "jumbo": false, "tmpDb": tmpDb, "tmpName": tmpName, "compressor": compressor,
         "tfr": tfr, "compression": compression, "tunedFill": tunedFill,
         "ps": ps, "measured": measured, "leaf": leaf
      };
   }

   async function calibrateTFR() {
      const sampled = await samplePacked();
      if (sampled.jumbo) return sampled.cal;
      const { tmpDb, tmpName, compressor, tfr, compression, tunedFill, ps, measured, leaf } = sampled;
      let modes = [];
      let shapes = [];
      try {
         if (strategy === 'shapeQuantile') {
            shapes = detectShapes(tmpDb, tmpName);
            if (shapes.length >= 2) {
               shapes = await measureShapeCompression(tmpDb, tmpName, shapes, compressor, compression);
            }
         } else if (strategy === 'quantile') {
            modes = detectSizeModes(tmpDb, tmpName, compression, Math.floor(tunedFill * (ps.dataPageSize || leaf)));
            if (modes.length >= 2) {
               modes = await measureModeCompression(tmpDb, tmpName, modes, compressor, compression);
            }
         }
      } catch(e) {
         console.log(`calibrate modes/shapes skipped: ${e.message || e}`);
         modes = [];
         shapes = [];
      } finally {
         dropTmpSample(tmpDb, tmpName, 'calibrate');
      }
      return { "tfr": tfr, "compression": compression, "avgObjSize": measured.avgObjSize, "ps": ps, "modes": modes, "shapes": shapes, "pageFillRatio": tunedFill };
   }

   // --- writeCover ---
   function shouldReplay({ extended, R }, policy = replay) {
      // Density covers pass replay:'never'. Freeze windows (naturalReplay) use
      // onExtend | never | always.
      if (policy === 'always') return { "replay": true, "reason": "always" };
      if (policy === 'never') return { "replay": false, "reason": "never" };
      if (extended) return { "replay": true, "reason": "extended" };
      if (!(Number.isFinite(R) && R > 0)) return { "replay": true, "reason": "R=0" };
      return { "replay": false, "reason": "no extend, R>0" };
   }

   function allocOf(b, cal, fillRatio, leaf, compression, batch) {
      if (Number(b.bson) > 0 || Number(b.packed) > 0) {
         return batchAllocBytes(b, leaf, fillRatio, compression);
      }
      return estimateRewriteBytes(b.n || batch, cal);
   }

   async function enqueueRewrite(b, enqueue, conc, tag) {
      const packedNote = Number(b.packed) > 0 ? ` packed=${Math.round(b.packed)}` : '';
      const bsonNote = Number(b.bson) > 0 ? ` bson=${Math.round(b.bson)}` : '';
      if (b.ids) {
         const shapeNote = b.shape != null && b.shape !== '' ? ` shape=${b.shape}` : '';
         console.log(`${tag} n=${b.n}${bsonNote}${packedNote}${shapeNote}`);
         await enqueue(rewriteIds(b.ids, { "expect": b.n }), conc);
         return;
      }
      const bounds = b.range.$lte !== undefined
                   ? `[${b.range.$gte}, ${b.range.$lte}]`
                   : `[${b.range.$gte}, ${b.range.$lt}]`;
      console.log(`${tag} n=${b.n}${bsonNote}${packedNote} filter=_id ${bounds}`);
      await enqueue(rewriteFilter({ "_id": b.range }, { "expect": b.n }), conc);
   }

   async function takeWindow(takeBatch, account, allocFn, maxBatches) {
      const windowCap = account.cap > 0 ? Math.max(account.minPage, account.remaining()) : account.minPage;
      const batches = [];
      let packed = 0, alloc = 0, n = 0, overflow = null;
      for (;;) {
         if (batches.length >= maxBatches) break;
         const b = await takeBatch();
         if (!b) break;
         const add = allocFn(b);
         if (batches.length && account.cap > 0 && alloc + add > windowCap) {
            overflow = b;
            break;
         }
         batches.push(b);
         packed += b.packed || 0;
         alloc += add;
         n += b.n || 0;
         if (account.cap > 0 && alloc >= windowCap) break;
      }
      return { "batches": batches, "packed": packed, "alloc": alloc, "n": n, "overflow": overflow, "windowCap": windowCap };
   }

   async function writeBatches(batches, enqueue, conc, tune, tag, throttle) {
      for (const b of batches) {
         if (throttle) await waitForDirtyUnder(tune);
         await enqueueRewrite(b, enqueue, conc, tag);
      }
   }

   async function maybeReplay(batches, account, policy, sz0, enqueue, conc, tune, tag, drainWrites) {
      const snap1 = await collSnapshot();
      const extended = (snap1.storageSize || 0) > sz0;
      const decision = shouldReplay({ "extended": extended, "R": account.R }, policy);
      if (!decision.replay) {
         console.log(`${tag} skip replay (${decision.reason}) storageSize=${snap1.storageSize} reusable=${snap1.freeStorageSize || 0}`);
         return snap1;
      }
      await account.settle();
      console.log(`${tag} replay batches=${batches.length} storageSize=${account.storageSize} reusable=${account.R} rewrite 2 (${decision.reason})`);
      await writeBatches(batches, enqueue, conc, tune, `${tag} replay`, true);
      await drainWrites();
      await account.settle();
      return await collSnapshot();
   }

   async function writeCover(label, cal, batchSource, nDocs, {
      freezeWindow = false,
      replay: replayOpt,
      oneGeneration = false,
      allowExtend = false
   } = {}) {
      // freezeWindow parks the current generation's _ids for maybeReplay.
      // allowExtend: cap = R + one leaf (EOF dest), then replay off it.
      const policy = replayOpt || (freezeWindow ? replay : 'never');
      const conc = Math.max(1, Number(writeConcurrency) > 0 ? Math.ceil(writeConcurrency) : 1);
      const tune = dirtyTune();
      const { packedBudget, fillRatio, leaf, compression } = packedPageBudget(cal);
      const packedCover = estimateRewriteBytes(nDocs, cal);
      const account = makeGeneration(await collSnapshot(), cal, allowExtend);
      const packedPctR = account.R > 0 ? 100 * packedCover / account.R : 0;
      const batch = tfrOverride > 0 ? tfrOverride : cal.tfr;
      console.log(`strategy: ${label} TFR=${cal.tfr} packedBudget=${packedBudget} pageFillRatio=${fillRatio} leaf=${leaf} C=${compression.toFixed(3)} docs=${nDocs} dirtyBudgetRatio=${account.fractional} ${formatGeneration(account)} packedCover≈${Math.round(packedCover)} (${packedPctR.toFixed(1)}% of R) writeConcurrency=${conc} replay=${policy} freezeWindow=${freezeWindow}`);

      const { drain: drainWrites, enqueue: enqueueWrite } = makeWritePool();
      const gen = typeof batchSource[Symbol.asyncIterator] === 'function'
                ? batchSource
                : (async function*() { for (const b of batchSource) yield b; })();
      let held = null, sourceDone = false;
      async function takeBatch() {
         if (held) {
            const b = held;
            held = null;
            return b;
         }
         if (sourceDone) return null;
         const step = await gen.next();
         if (step.done) {
            sourceDone = true;
            return null;
         }
         return step.value;
      }
      const allocFn = b => allocOf(b, cal, fillRatio, leaf, compression, batch);

      let pass = 0, packedDone = 0, prevSz = account.storageSize;
      let lastSettledG = account.G, plateauStreak = 0, coverStop = null;

      function applyAimd({ extended, G }) {
         // Reclaim EOF-extend is intentional; do not AIMD or stop that path here.
         if (allowExtend) return { "stop": false };
         if (G <= reuseFloor) {
            return {
               "stop": true,
               "reason": `G=${(100 * G).toFixed(1)}% <= reuseFloor ${reuseFloor}`
            };
         }
         if (lastSettledG != null && Math.abs(G - lastSettledG) < densityPlateauEps) {
            plateauStreak++;
            if (plateauStreak >= densityPlateauN) {
               return {
                  "stop": true,
                  "reason": `density plateau G=${(100 * G).toFixed(1)}%`
               };
            }
         } else {
            plateauStreak = 0;
         }
         lastSettledG = G;
         if (extended) aimdDecrease('storageSize extend');
         else aimdIncrease('settled no extend');
         return { "stop": false };
      }

      if (!allowExtend && account.G <= reuseFloor) {
         console.log(`${label}: skip cover ${formatGeneration(account)} (G<=reuseFloor ${reuseFloor})`);
         return { "stopped": true, "reason": `G<=reuseFloor ${reuseFloor}` };
      }

      for (;;) {
         await writeGate(tune, async(waited) => {
            if (waited.completed) {
               await drainWrites();
               const beforeSz = account.storageSize;
               await account.refresh();
               console.log(`checkpoint: settled stats ${formatGeneration(account)}`);
               if (!allowExtend && !freezeWindow) {
                  const decision = applyAimd({
                     "extended": account.storageSize > beforeSz,
                     "G": account.G
                  });
                  if (account.storageSize > beforeSz) prevSz = account.storageSize;
                  if (decision.stop) coverStop = decision;
               }
            }
         });
         if (coverStop) {
            console.log(`${label}: cover stopped (${coverStop.reason})`);
            break;
         }
         if (!allowExtend && account.G <= reuseFloor) {
            coverStop = {
               "stop": true,
               "reason": `G=${(100 * account.G).toFixed(1)}% <= reuseFloor ${reuseFloor}`
            };
            console.log(`${label}: cover stopped (${coverStop.reason})`);
            break;
         }
         if (account.cap > 0 && account.used > 0 && account.remaining() < account.minPage) {
            await drainWrites();
            const beforeSz = account.storageSize;
            await account.settle();
            if (!allowExtend && !freezeWindow) {
               const decision = applyAimd({
                  "extended": account.storageSize > beforeSz,
                  "G": account.G
               });
               if (account.storageSize > beforeSz) prevSz = account.storageSize;
               if (decision.stop) {
                  coverStop = decision;
                  console.log(`${label}: cover stopped (${coverStop.reason})`);
                  break;
               }
               await account.refresh();
            }
         }
         const maxBatches = freezeWindow ? Infinity : 1;
         const win = await takeWindow(takeBatch, account, allocFn, maxBatches);
         if (win.overflow) held = win.overflow;
         if (!win.batches.length) break;
         if (!freezeWindow && account.wouldExceed(win.alloc)) {
            await drainWrites();
            const beforeSz = account.storageSize;
            await account.settle();
            if (!allowExtend) {
               const decision = applyAimd({
                  "extended": account.storageSize > beforeSz,
                  "G": account.G
               });
               if (account.storageSize > beforeSz) prevSz = account.storageSize;
               if (decision.stop) {
                  coverStop = decision;
                  console.log(`${label}: cover stopped (${coverStop.reason})`);
                  break;
               }
               await account.refresh();
            }
         }
         account.debit(win.alloc);
         pass++;
         packedDone += win.packed;
         const tag = `${label} ${pass}`;
         if (freezeWindow) {
            const sz0 = (await collSnapshot()).storageSize || 0;
            console.log(`${tag} packedDone=${Math.round(packedDone)}/${Math.round(packedCover)} window n=${win.n} batches=${win.batches.length} packed=${Math.round(win.packed)} alloc=${Math.round(win.alloc)} R=${account.R} cap=${Math.round(win.windowCap)} storageSize=${sz0} rewrite 1`);
            await writeBatches(win.batches, enqueueWrite, conc, tune, tag, true);
            await drainWrites();
            await maybeReplay(win.batches, account, policy, sz0, enqueueWrite, conc, tune, tag, drainWrites);
            const snap2 = await collSnapshot();
            const dSz = (snap2.storageSize || 0) - (prevSz || 0);
            console.log(`${label} cycle ${pass} packedDone=${Math.round(packedDone)}/${Math.round(packedCover)} alloc=${Math.round(win.alloc)} ${formatGeneration(account)} used=${Math.round(account.used)} dStorageSize=${dSz}${dSz > 0 ? ' EXTEND' : ''}`);
            if ((snap2.storageSize || 0) > (prevSz || 0)) prevSz = snap2.storageSize;
            if (!allowExtend) {
               const g2 = generationCap(snap2, cal);
               const decision = applyAimd({ "extended": dSz > 0, "G": g2.G });
               if (decision.stop) {
                  coverStop = decision;
                  console.log(`${label}: cover stopped (${coverStop.reason})`);
                  break;
               }
               await account.refresh(snap2);
            }
         } else {
            await writeBatches(win.batches, enqueueWrite, conc, tune, tag, false);
         }
         if (oneGeneration) break;
      }
      await drainWrites();
      console.log(`${label} done batches=${pass} packedDone=${Math.round(packedDone)} txnFailed=${txnFailed}`);
      console.log(EJSON.stringify({ "state": "settled storage", ...await collSnapshot() }));
      return coverStop
         ? { "stopped": true, "reason": coverStop.reason }
         : { "stopped": false };
   }

   // --- reclaim ---
   function needsReclaim(snap) {
      const b = generationCap(snap);
      if (b.G <= reuseFloor) return false;
      return b.R > 1048576;
   }

   async function reclaimAfter(label, cal) {
      // After density. Tail: $natural:-1 one window of R + one dest leaf (EOF
      // extend), settle, replay those _ids, settle. Repeat while G > reuseFloor
      // and storageSize falls. none skips.
      if (reclaim === 'none') {
         console.log(`${label}: skip reclaim (reclaim=none)`);
         return;
      }
      await waitForCheckpoint({ "settle": true });
      let snap = await collSnapshot();
      if (!needsReclaim(snap)) {
         console.log(`${label}: skip reclaim ${formatGeneration(generationCap(snap, cal))} (G<=reuseFloor ${reuseFloor})`);
         return;
      }
      const maxRounds = 8;
      for (let round = 1; round <= maxRounds; round++) {
         snap = await collSnapshot();
         const g0 = generationCap(snap, cal, true);
         if (!needsReclaim(snap)) {
            console.log(`${label}: reclaim done ${formatGeneration(generationCap(snap, cal))}`);
            return;
         }
         const nDocs = nDocsFrom(snap);
         const sz0 = snap.storageSize || 0;
         console.log(`${label}: reclaim tail ${round}/${maxRounds} $natural:-1 EOF-extend+replay ${formatGeneration(g0)}`);
         await writeCover(`${label} reclaim ${round}`, cal, naturalPackedBatches(cal, nDocs, -1), nDocs, {
            "freezeWindow": true,
            "replay": "always",
            "oneGeneration": true,
            "allowExtend": true
         });
         await waitForCheckpoint({ "settle": true });
         const after = await collSnapshot();
         const dSz = (after.storageSize || 0) - sz0;
         const g1 = generationCap(after, cal);
         if (dSz < 0) {
            console.log(`${label}: TRIM dStorageSize=${dSz} ${formatGeneration(g1)}`);
         } else {
            console.log(`${label}: no ftruncate dStorageSize=${dSz} ${formatGeneration(g1)} (EOF generation did not become last extent)`);
            return;
         }
         if (!needsReclaim(after)) return;
      }
   }

   // --- run ---
   async function eachCoverPass(defaultN, body) {
      const n = coverPassCount(defaultN);
      for (let pass = 1; pass <= n; pass++) await body(pass, n);
   }

   function naturalCurator(kind, dir) {
      return (cal, nDocs) => {
         logCurator(kind, cal, `$natural:${dir} scan nDocs=${nDocs}`);
         return naturalPackedBatches(cal, nDocs, dir);
      };
   }

   async function run() {
      // preflight → calibrate → writeCover × passes → reclaimAfter.
      preflightDropTmpSamples();
      const plans = {
         "naturalReplay": {
            "curator": naturalCurator('naturalReplay', naturalDir),
            "freezeWindow": true
         },
         "naturalWindow": {
            "curator": naturalCurator('naturalWindow', naturalDir),
            "freezeWindow": false,
            "replay": "never"
         },
         "quantile": {
            "curator": startQuantileCurator,
            "freezeWindow": false,
            "replay": "never"
         },
         "shapeQuantile": {
            "curator": startShapeQuantileCurator,
            "freezeWindow": false,
            "replay": "never"
         }
      };
      const plan = plans[strategy];
      const srcSnap = await collSnapshot();
      console.log(EJSON.stringify({ "state": "initial storage", ...srcSnap }));
      const cal = await calibrateTFR();
      const nDocs0 = nDocsFrom(srcSnap);
      let coverHalt = null;
      await eachCoverPass(1, async(pass, n) => {
         if (coverHalt) return;
         const snap = pass === 1 ? srcSnap : await collSnapshot();
         const nDocs = pass === 1 ? nDocs0 : nDocsFrom(snap);
         const tag = n > 1 ? `${strategy} ${pass}/${n}` : strategy;
         if (n > 1) {
            console.log(`${strategy}: pass ${pass}/${n} nDocs=${nDocs} freezeWindow=${plan.freezeWindow}`);
         }
         const result = await writeCover(tag, cal, plan.curator(cal, nDocs), nDocs, {
            "freezeWindow": plan.freezeWindow,
            "replay": plan.replay
         });
         if (result && result.stopped) {
            coverHalt = result;
            return;
         }
         if (pass < n) await waitForCheckpoint({ "settle": true });
      });
      if (coverHalt)
         console.log(`${strategy}: cover stopped (${coverHalt.reason})`);
      await reclaimAfter(strategy, cal);
   }

   try {
      await run();
   } catch(e) {
      console.log('[red][ERROR][/]', e.errmsg || e.message || String(e));
      throw e;
   }
})();

// EOF
