// SPDX-License-Identifier: MIT
/*
 *  Name: "dbstats.js"
 *  Version: "2.0.5"
 *  Description: "DB storage stats uber script"
 *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
 *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
 *  Roadmap: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/ROADMAP.md" (required context)
 *
 *  Dual-shell snapshot: legacy/mongo-shell (v0.12.19). This file is mongosh-only.
 */

// Usage: mongosh [connection options] --quiet [--eval 'var options = {...};'] [-f|--file] </path/to/>dbstats.js
// Overlay: dbstats-options.jsonc (cwd, --file dir, $MDBLIB, ~/.mongodb). Missing default is silent.
// Explicit path: var optionsFile = "PATH". --eval var options overlays the file.
// load('dbstats.js') gathers quietly. mongosh load() returns true; the contract is __dbstatsLastContract.

/*
 *  options = {
 *     filter: {
 *        db: <null|<string>|/<regex>/>,
 *        collection: <null|<string>|/<regex>/>,
 *        system: <true|false|'include'|'exclude'|'only'> // default true/'include'; system.*|replset.*
 *     },
 *     sort: {
 *        db: {
 *           name: <1|0|-1>,
 *           dataSize: <1|0|-1>,
 *           storageSize: <1|0|-1>,
 *           freeStorageSize: <1|0|-1>,
 *           idxStorageSize: <1|0|-1>,
 *           idxFreeStorageSize: <1|0|-1>,
 *           reuse: <1|0|-1>,
 *           idxReuse: <1|0|-1>,
 *           compaction: <1|0|-1>,
 *           compression: <1|0|-1>,
 *           objects: <1|0|-1>
 *        },
 *        collection: {
 *           name: <1|0|-1>,
 *           dataSize: <1|0|-1>,
 *           storageSize: <1|0|-1>,
 *           freeStorageSize: <1|0|-1>,
 *           reuse: <1|0|-1>,
 *           compaction: <1|0|-1>,
 *           compression: <1|0|-1>,
 *           objects: <1|0|-1>
 *        },
 *        view: {
 *           name: <1|0|-1>
 *        },
 *        namespace: {
 *           namespace: <1|0|-1>,
 *           dataSize: <1|0|-1>,
 *           storageSize: <1|0|-1>,
 *           freeStorageSize: <1|0|-1>,
 *           reuse: <1|0|-1>,
 *           compaction: <1|0|-1>,
 *           compression: <1|0|-1>,
 *           objects: <1|0|-1>
 *        },
 *        index: {
 *           name: <1|0|-1>,
 *           idxDataSize: <1|0|-1>,
 *           idxStorageSize: <1|0|-1>,
 *           idxFreeStorageSize: <1|0|-1>,
 *           reuse: <1|0|-1>,
 *           compaction: <1|0|-1>
 *        }
 *     },
 *     limit: {
 *        n: <int>, // 0 = unlimited; printer top-N after verbosity (rank by sort, else reclaimable); JSON stays full
 *        dataSize: <int>, // min floors, 0 = off
 *        storageSize: <int>,
 *        freeStorageSize: <int>,
 *        reuse: <number>, // ratio 0–1, or percent if > 1
 *        compression: <number>,
 *        objects: <int>
 *     },
 *     output: {
 *        format: <'tabular'|'table'|'nsTable'|'json'|'html'>, // 'table' aliases 'tabular'
 *        concurrency: <int>, // 0 = auto (connecting pools 8 mongod / 4 mongos). Member children share one driver cap of 8, or this value, and each child maxPoolSize matches it.
 *        verbosity: <'full'|'summary'|'summaryIdx'|'compactOnly'> // printer: full = collections+indexes+views; summary = DB rollup; summaryIdx = collections+indexes; compactOnly = compact/rebuild/wait/resync rows
 *        profile: <true|false> // default false; gather phase timings + $stats/$collStats histograms (JSON additive `profile`; preGatherMs / sinceScriptMs)
 *     },
 *     topology: {
 *        discover: <true|false>, // default true; shared-tier / serverless stay one node (compact/autoCompact cannot run)
 *        depth: <'summary'|'expanded'> // default expanded = catalog+$collStats per member, one table per node; summary = $stats remotes + connecting catalog + member footer
 *        // sharded: CSRS members are listed; mongos row is cluster data (no local/metadata) when they are
 *        // MongoDB 8+: shard-local directShardOperations is granted for the walk and revoked after
 *     },
 *     catalog: <'auto'|'legacy'|'listCatalog'|'listClusterCatalog'> // default auto
 *  }
 */

/*
 *  Examples of using filters with namespace regex:
 *
 *    mongosh --quiet --eval 'var options = { filter: { db: "^database$" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { filter: { collection: "^c.+" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { filter: { db: /(^(?!(d.+)).+)/i, collection: /collection/i } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { filter: { system: false } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { filter: { system: "only" } };' -f dbstats.js
 *
 *  Examples of using sorting:
 *
 *    mongosh --quiet --eval 'var options = { sort: { collection: { dataSize: -1 }, index: { idxStorageSize: -1 } } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { sort: { collection: { freeStorageSize: -1 }, index: { idxFreeStorageSize: -1 } } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { sort: { collection: { reuse: -1 }, index: { reuse: -1 } } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { sort: { collection: { compaction: -1 }, index: { compaction: -1 } } };' -f dbstats.js
 *
 *  Examples of using formatting:
 *
 *    mongosh --quiet --eval 'var options = { output: { format: "tabular" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { format: "table" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { format: "json" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { format: "html" } };' -f dbstats.js > dbstats.html
 *    mongosh --quiet --eval 'var options = { output: { verbosity: "summary" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { verbosity: "summaryIdx" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { verbosity: "compactOnly" } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { limit: { n: 20 } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { verbosity: "compactOnly" }, limit: { n: 10, freeStorageSize: 1048576 } };' -f dbstats.js
 *
 *  Examples of catalog listing:
 *
 *    mongosh --quiet --eval 'var options = { catalog: "auto" };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { catalog: "legacy" };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { catalog: "listCatalog" };' -f dbstats.js
 *
 *  Examples of topology fan-out:
 *
 *    mongosh --quiet --eval 'var options = { topology: { discover: false } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { topology: { depth: "summary" } };' -f dbstats.js
 *
 *  Gather profiling (tuning; default off). Tabular prints a PROFILE block; json/html
 *  add a `profile` key (phases, $stats/$collStats min/p50/p95/max, overlap, slowest,
 *  preGatherMs, sinceScriptMs).
 *
 *    mongosh --quiet --eval 'var options = { output: { profile: true } };' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { format: "json", profile: true } };' -f dbstats.js
 *
 *  Examples of an options file (JSONC). filter.db / filter.collection are strings
 *  ("^app$" or "/pat/i"); JSON has no RegExp. Missing dbstats-options.jsonc is silent.
 *
 *    mongosh --quiet --eval 'var optionsFile = "/path/to/dbstats-options.jsonc"' -f dbstats.js
 *    mongosh --quiet --eval 'var options = { output: { format: "json" } };' -f dbstats.js
 */

/*
 *  Load helper mdblib.js (https://github.com/tap1r/mongodb-scripts/blob/master/src/mdblib.js)
 *  Save libs to the $MDBLIB or other valid search path
 *  Do not declare options or optionsFile in this file (eval globals).
 */

(() => {
   const __script = { "name": "dbstats.js", "version": "2.0.5" };
   __dbstatsScriptStarted = Date.now();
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
   function isDbstatsCliFile() {
      /*
       *  mongosh --file/-f (or positional *.js) targeting this script.
       *  load() from a REPL or another --file is module mode.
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
      return files.some(f => /(^|[\\/])dbstats\.js$/i.test(String(f)));
   }
   __dbstatsCliFile = isDbstatsCliFile();
   const optionsDefaults = {
      "filter": {
         "db": new RegExp(/.+/),
         "collection": new RegExp(/.+/),
         "system": true // true|'include' (default) | false|'exclude' | 'only' — see mdblib systemCollectionFilter
      },
      "sort": {
         "db": {
            "name": 0,
            "dataSize": 0,
            "storageSize": 0,
            "idxStorageSize": 0,
            "freeStorageSize": 0,
            "idxFreeStorageSize": 0,
            "reuse": 0,
            "idxReuse": 0,
            "compression": 0,
            "objects": 0,
            "compaction": 0
         },
         "collection": {
            "name": 0,
            "dataSize": 0,
            "storageSize": 0,
            "freeStorageSize": 0,
            "reuse": 0,
            "compression": 0,
            "objects": 0,
            "compaction": 0
         },
         "view": {
            "name": 1
         },
         "namespace": {
            "name": 0, // do not use
            "namespace": 0,
            "dataSize": 0,
            "storageSize": 0,
            "freeStorageSize": 0,
            "reuse": 0,
            "compression": 0,
            "objects": 0,
            "compaction": 0
         },
         "index": {
            "name": 0,
            "idxDataSize": 0,
            "idxStorageSize": 0,
            "idxFreeStorageSize": 0,
            "reuse": 0,
            "compaction": 0
         }
      },
      "limit": {
         "n": 0, // 0 = unlimited; printer top-N after verbosity
         "dataSize": 0,
         "storageSize": 0,
         "freeStorageSize": 0,
         "reuse": 0,
         "compression": 0,
         "objects": 0
      },
      "output": {
         "format": "tabular", // ['tabular'|'table'|'nsTable'|'json'|'html'] ('table' → 'tabular')
         "concurrency": 0, // 0 = auto (8 mongod / 4 mongos); global $collStats in-flight cap + $stats / catalog pools
         "verbosity": "full", // ['full'|'summary'|'summaryIdx'|'compactOnly'] printer; JSON stays the full contract
         "profile": false // gather phase + $stats/$collStats histograms; JSON additive `profile`
      },
      "topology": {
         "discover": true, // [true|false]
         "depth": "expanded" // ['summary'|'expanded']; replica / sharded / output.topology alias depth
      },
      "catalog": "auto" // ['auto'|'legacy'|'listCatalog'|'listClusterCatalog']
   };
   const overlay = (typeof options !== 'undefined' && options) ? options : null;
   const explicitFile = (typeof optionsFile !== 'undefined') ? optionsFile : null;
   __dbstatsResolved = resolveOptions({
      "defaults": optionsDefaults,
      "file": 'dbstats-options.jsonc',
      "optionsFile": explicitFile,
      overlay,
      "revive": {
         "filter.db": 'regex',
         "filter.collection": 'regex'
      },
      "aliases": {
         "output.format": { "table": 'tabular' }
      }
   });
   const resolvedOpts = (__dbstatsResolved && __dbstatsResolved.options) || optionsDefaults;
   const __dbstatsOutFmt = (resolvedOpts.output && resolvedOpts.output.format) || '';
   const jsonCli = __dbstatsOutFmt === 'json' || __dbstatsOutFmt === 'html';
   __dbstatsJsonCli = jsonCli;
   if (__dbstatsCliFile && !jsonCli) {
      if (typeof __mdblibShellIncompatible !== 'undefined' && __mdblibShellIncompatible) {
         console.log(`\n[red][WARN] Possible incompatible non-GA shell version detected: ${__mdblibShellIncompatible}[/]`);
      }
      console.log(`\n[yellow]${__comment}[/]\n`);
      if (__dbstatsResolved && Array.isArray(__dbstatsResolved.warnings)) {
         __dbstatsResolved.warnings.forEach(w => {
            console.log(`[red][WARN] ${w.message}[/]`);
         });
      }
   }
})();

(() => {
   /*
    *  Minimum useful roles for a full report:
    *  clusterMonitor@admin && readAnyDatabase@admin
    *  (or a stronger admin role). Unauthenticated / localhost exception skips the warn.
    *  Unauthorized is folded into connectionStatus (no extra features command).
    */
   const monitorRoles = ['clusterMonitor'];
   const adminRoles = ['atlasAdmin', 'clusterAdmin', 'backup', 'root', '__system'];
   const dbRoles = ['dbAdminAnyDatabase', 'readAnyDatabase', 'readWriteAnyDatabase'];

   let authenticatedUsers = [];
   let authenticatedUserRoles = [];
   try {
      const cs = db.adminCommand({ "connectionStatus": 1 });
      const authInfo = (cs && cs.authInfo) || {};
      authenticatedUsers = Array.isArray(authInfo.authenticatedUsers)
         ? authInfo.authenticatedUsers : [];
      authenticatedUserRoles = Array.isArray(authInfo.authenticatedUserRoles)
         ? authInfo.authenticatedUserRoles : [];
   } catch (e) {
      if (e.codeName == 'Unauthorized' || +e.code === 13 || /not authorized|unauthorized/i.test(e.errmsg || e.message || '')) {
         __dbstatsAuthRequired = true;
         const jsonCli = (typeof __dbstatsJsonCli !== 'undefined' && __dbstatsJsonCli);
         if (__dbstatsCliFile && !jsonCli) console.log('[red][ERR] MongoServerError: Unauthorized user requires authentication[/]');
      }
   }

   // Privilege-inferred Compass ghosts (showPrivileges merge) are TABLED.
   const hasAdminRole = authenticatedUserRoles.some(
      ({ role, db: roleDb }) => adminRoles.includes(role) && roleDb == 'admin'
   );
   const hasMonitorRole = authenticatedUserRoles.some(
      ({ role, db: roleDb }) => monitorRoles.includes(role) && roleDb == 'admin'
   );
   const hasReadAnyRole = authenticatedUserRoles.some(
      ({ role, db: roleDb }) => dbRoles.includes(role) && roleDb == 'admin'
   );

   const authFailed = typeof __dbstatsAuthRequired !== 'undefined' && __dbstatsAuthRequired;
   const isUnauthenticated = !authFailed && authenticatedUsers.length === 0; // localhost exception / auth off
   const hasMonitorAndRead = hasMonitorRole && hasReadAnyRole;
   const authzAdequate = !authFailed && (isUnauthenticated || hasAdminRole || hasMonitorAndRead);
   __dbstatsLacksClusterMonitor = authFailed || (!isUnauthenticated && !hasMonitorRole && !hasAdminRole);
   const jsonCli = (typeof __dbstatsJsonCli !== 'undefined' && __dbstatsJsonCli);
   __dbstatsAuthzInadequate = !authzAdequate;

   if (!authzAdequate && __dbstatsCliFile && !jsonCli) {
      console.log(`[red][WARN] The connecting user's authz privileges may be inadequate to report all namespaces statistics[/]`);
      console.log(`[red][WARN] consider inheriting the built-in roles for 'clusterMonitor@admin' and 'readAnyDatabase@admin' at a minimum[/]`);
   }
})();

(async () => {
   /*
    *  User defined parameters
    */
   const resolved = (typeof __dbstatsResolved !== 'undefined' && __dbstatsResolved) || { "options": {}, "warnings": [] };
   const filterOptions = resolved.options.filter;
   const sortOptions = resolved.options.sort;
   const outputOptions = resolved.options.output;
   const catalogMode = resolved.options.catalog;
   const limitOptions = resolved.options.limit;
   const topologyOptions = resolved.options.topology;

   /*
    *  Global defaults
    */

   // scalar unit B, KiB, MiB, GiB, TiB, PiB
   const scaled = new AutoFactor();

   // formatting preferences
   // Names sit on their own line. Metric rows indent two spaces ("Data size"
   // starts at column 2). Free to Object count keeps a gap of 3. Data size
   // to Compression, Compression to Size, and count to Action are one space
   // tighter. "Free / reuse" is 12 characters in a 17-wide column, so the
   // gap after Size on disk is 6. Width 17 holds "29.38 MiB / 55.8%".
   // HTML already says "Free / reuse".
   typeof columnWidth === 'undefined' && (columnWidth = 14) || columnWidth;
   typeof rowHeader === 'undefined' && (rowHeader = 40) || rowHeader;
   const statsIndent = '';
   const fieldPad = 2;
   const dataWidth = 'Data size'.length + fieldPad;
   const compressionWidth = 'Compression'.length + (fieldPad - 1);
   const sizeWidth = 'Size on disk'.length + (fieldPad - 1);
   const freeWidth = 17;
   const objectWidth = 'Object count'.length + fieldPad;
   const actionWidth = 'Action'.length + (fieldPad - 1);
   const metricsLineWidth = dataWidth + 1 + compressionWidth + 1 + sizeWidth + 1
      + freeWidth + 1 + objectWidth + 1 + actionWidth;
   typeof termWidth === 'undefined' && (termWidth = statsIndent.length + metricsLineWidth) || termWidth;

   // connection preferences
   typeof readPref === 'undefined' && (readPref = (hello().secondary) ? 'secondaryPreferred' : 'primaryPreferred');

   /*
    *  Gather
    */
   async function main() {
      /*
       *  main
       */
      let { 'format': formatOutput = 'tabular' } = outputOptions;
      if (formatOutput === 'table') formatOutput = 'tabular'; // alias

      const dbStats = await getStats();
      if (!__dbstatsCliFile && formatOutput !== 'json') return toJsonContract(dbStats);

      switch (formatOutput) {
         case 'json':
            return jsonOut(dbStats);
         case 'html':
            return htmlOut(dbStats);
         case 'nsTable':
            nsTableOut(dbStats);
            break;
         case 'tabular':
         default:
            tableOut(dbStats);
      }

      if (dbStats.profile) printGatherProfile(dbStats.profile);
      return toJsonContract(dbStats);
   }

   function createGatherProfile(enabled) {
      /*
       *  Wall-clock gather profiler. Off unless output.profile is true.
       *  dbStats / collStats overlap is sum(per-item ms) / that phase wall
       *  (mapPool). start/end record overlapping phases; phase() is sequential
       *  from mark.
       */
      const t0 = Date.now();
      const scriptStarted = (typeof __dbstatsScriptStarted === 'number')
         ? __dbstatsScriptStarted
         : t0;
      const phases = [];
      const coll = [];
      const dbs = [];
      const spans = {};
      const handleNodes = new WeakMap();
      let mark = t0;
      let scope = 'connecting';
      const pushPhase = (name, ms, extra) => {
         phases.push(Object.assign({ "name": name, "node": scope, "ms": ms }, extra || {}));
      };
      const sampleDist = (samples, phaseName) => {
         const xs = samples.map(s => s.ms).filter(Number.isFinite).sort((a, b) => a - b);
         const pick = (p) => xs.length
            ? xs[Math.min(xs.length - 1, Math.max(0, Math.floor(p * (xs.length - 1))))]
            : null;
         const phase = [...phases].reverse().find(p => p.name === phaseName);
         const wall = phase ? phase.ms : 0;
         const sum = xs.reduce((a, b) => a + b, 0);
         return {
            "n": xs.length,
            "minMs": xs.length ? xs[0] : null,
            "p50Ms": pick(0.5),
            "p95Ms": pick(0.95),
            "maxMs": xs.length ? xs[xs.length - 1] : null,
            "sumMs": sum,
            "overlap": (wall > 0 && sum > 0) ? +(sum / wall).toFixed(2) : null,
            "slowest": samples.slice().sort((a, b) => b.ms - a.ms).slice(0, 15)
         };
      };
      return {
         "enabled": enabled === true,
         t0,
         scriptStarted,
         setScope(name) { scope = name || 'connecting'; },
         phase(name, extra) {
            if (enabled !== true) return;
            const n = Date.now();
            pushPhase(name, n - mark, extra);
            mark = n;
         },
         start(name) {
            if (enabled !== true) return;
            spans[name] = Date.now();
         },
         end(name, extra) {
            if (enabled !== true) return;
            const n = Date.now();
            const t = (spans[name] != null) ? spans[name] : mark;
            pushPhase(name, n - t, extra);
            delete spans[name];
         },
         touch() { mark = Date.now(); },
         sampleDb(name, durationMs, node) {
            if (enabled !== true) return;
            dbs.push({ "db": name, "ms": durationMs, "node": node || scope });
         },
         sampleColl(ns, durationMs, node) {
            if (enabled !== true) return;
            coll.push({ "ns": ns, "ms": durationMs, "node": node || scope });
         },
         nodeForHandle(handle) {
            return (handle && handleNodes.get(handle)) || scope;
         },
         fork(nodeName) {
            /*
             *  One clock and one node label per member gather. Pushes land
             *  on this profile. A shared mark would bill every member to
             *  whichever gather ran last.
             */
            const localScope = nodeName || 'remote';
            const localSpans = {};
            let localMark = Date.now();
            return {
               "enabled": enabled === true,
               setScope() {},
               phase(name, extra) {
                  if (enabled !== true) return;
                  const n = Date.now();
                  phases.push(Object.assign({
                     "name": name, "node": localScope, "ms": n - localMark
                  }, extra || {}));
                  localMark = n;
               },
               start(name) {
                  if (enabled !== true) return;
                  localSpans[name] = Date.now();
               },
               end(name, extra) {
                  if (enabled !== true) return;
                  const n = Date.now();
                  const t = (localSpans[name] != null) ? localSpans[name] : localMark;
                  phases.push(Object.assign({
                     "name": name, "node": localScope, "ms": n - t
                  }, extra || {}));
                  delete localSpans[name];
               },
               touch() { localMark = Date.now(); },
               sampleDb(name, durationMs) {
                  if (enabled !== true) return;
                  dbs.push({ "db": name, "ms": durationMs, "node": localScope });
               },
               sampleColl(ns, durationMs) {
                  if (enabled !== true) return;
                  coll.push({ "ns": ns, "ms": durationMs, "node": localScope });
               },
               bindHandle(handle) {
                  if (handle) handleNodes.set(handle, localScope);
               }
            };
         },
         finalize(extra) {
            if (enabled !== true) return null;
            const now = Date.now();
            return Object.assign({
               "elapsedMs": now - t0,
               "preGatherMs": t0 - scriptStarted,
               "sinceScriptMs": now - scriptStarted,
               "startedAt": new Date(t0).toISOString(),
               "scriptStartedAt": new Date(scriptStarted).toISOString(),
               phases,
               "dbStats": sampleDist(dbs, 'dbStats'),
               "collStats": sampleDist(coll, 'collStats')
            }, extra || {});
         }
      };
   }

   async function getStats() {
      /*
       *  Connecting gather starts on the shell client. Each remote member
       *  opens one child. The shard-local grant runs on that session before
       *  the member's user-database stats, and the revoke runs on it before
       *  close. The shell client keeps the free helpers. Each child is
       *  mdblib.for and does not assign db.
       */
      const profile = createGatherProfile(outputOptions.profile === true);
      const topology = TopologySnapshot.fromSession();
      markMongosClusterData(topology);
      const jsonCli = outputOptions.format === 'json' || outputOptions.format === 'html';
      if (__dbstatsCliFile && !jsonCli
         && typeof __mdblibServerUnsupported !== 'undefined' && __mdblibServerUnsupported) {
         console.log(`\n[red][ERROR] Unsupported mongod/s version detected: ${__mdblibServerUnsupported}[/]`);
      }
      profile.phase('topology', {
         "kind": (topology.cluster && topology.cluster.kind) || null
      });
      const hud = new MiniHud({
         "enabled": __dbstatsCliFile && !jsonCli
      });

      if (__dbstatsCliFile && !jsonCli && !hud.enabled) console.log('');

      const origFetch = CollectionStats.prototype.fetchStats;
      if (profile.enabled) {
         CollectionStats.prototype.fetchStats = async function (dbName, cache, handle) {
            const t0 = Date.now();
            try {
               return await origFetch.call(this, dbName, cache, handle);
            } finally {
               const dbn = dbName || this.dbName || '';
               profile.sampleColl(
                  `${dbn}.${this.name}`,
                  Date.now() - t0,
                  profile.nodeForHandle(handle)
               );
            }
         };
      }

      const connectingP = gatherDbPath({
         "host": topology.connecting || HostNode.discover(),
         hud,
         "depth": 'expanded',
         profile
      });
      connectingP.catch(() => {});
      let roleWarnings = [];
      try {
         if (topologyOptions.discover !== false) {
            // MongoDB 8+ user-database dbStats on a shard needs the
            // shard-local directShardOperations role (mongos grant is not enough).
            // One child client grants, gathers, and revokes. Member gathers
            // wait until every grant attempt has finished. The connecting
            // gather is already running on the shell client.
            profile.start('remoteGather');
            const roleBook = directShardRoleBook(topology);
            try {
               await topology.materializeNodes({
                  "depth": topologyDepth(),
                  "poolSize": childPoolSize(),
                  "prepare": roleBook
                     ? ((session, helloDoc, node) => directShardRoleOnSession(session, roleBook, helloDoc, node))
                     : undefined,
                  "finish": roleBook
                     ? ((session, _hello, node, status) => finishDirectShardRole(session, roleBook, node, status))
                     : undefined,
                  "gather": (node, { depth, session, gate } = {}) => gatherDbPath({
                     "host": node,
                     hud,
                     "depth": depth || 'summary',
                     "hudLabel": node && node.instance,
                     "profile": (profile && typeof profile.fork === 'function')
                        ? profile.fork(node && node.instance)
                        : profile,
                     session,
                     gate
                  }),
                  "onProgress": ({ node, index, total }) => {
                     hud.render(
                        `[cyan]topology[/]  ${index + 1}/${total}  ${node && node.instance || ''}`,
                        { "force": true }
                     );
                  }
               });
            } finally {
               if (roleBook) roleWarnings = directShardRoleWarnings(roleBook);
               profile.end('remoteGather', {
                  "nodes": Array.isArray(topology.nodes) ? topology.nodes.length : 0,
                  "kind": (topology.cluster && topology.cluster.kind) || null
               });
            }
         }
         const dbPath = await connectingP;
         dbPath.topology = topology;
         topology.aggregate = dbPath;
         if (topology.connecting) topology.connecting.stats = dbPath;
         if (roleWarnings.length) {
            dbPath.gatherWarnings = (dbPath.gatherWarnings || []).concat(roleWarnings);
         }
         dbPath.profile = profile.finalize({
            "concurrency": statsConcurrency(),
            "catalogBuilder": dbPath.catalogBuilder || null,
            "catalogFallback": dbPath.catalogFallback === true
         });
         return dbPath;
      } finally {
         await connectingP.catch(() => {});
         if (profile.enabled) CollectionStats.prototype.fetchStats = origFetch;
         hud.clear();
      }
   }

   async function gatherDbPath({ host, hud, depth = 'expanded', hudLabel, profile, session, gate } = {}) {
      /*
       *  One session: $stats all DBs; expanded also catalogs and $collStats.
       *  Same filters as the connecting gather. hud may be a no-op MiniHud.
       *  session is mdblib.for(childDb) on a remote member. Absent, free
       *  helpers read the connecting shell.
       */
      const bound = session && session.db;
      const limit = (fn) => (typeof gate === 'function' ? gate(fn) : fn());
      if (bound && profile && typeof profile.bindHandle === 'function') {
         profile.bindHandle(bound);
      }
      const dbPath = new DbPathStats({
         "host": host || HostNode.discover()
      });
      let { 'db': dbFilter, 'collection': collFilter, 'system': systemOpt = true } = filterOptions;
      collFilter = new RegExp(collFilter);
      const acceptCollName = systemCollectionFilter(systemOpt);
      const concurrency = statsConcurrency(session);
      const prefix = hudLabel ? `[cyan]node[/] ${hudLabel}  ` : '';
      const paint = (line, opts) => { if (hud && typeof hud.render === 'function') hud.render(line, opts); };
      const bar = (frac) => (hud && typeof hud.bar === 'function') ? hud.bar(frac) : '';
      if (profile && typeof profile.setScope === 'function') {
         profile.setScope(hudLabel || 'connecting');
      }
      const mark = (name, extra) => {
         if (profile && typeof profile.phase === 'function') profile.phase(name, extra);
      };
      const spanStart = (name) => {
         if (profile && typeof profile.start === 'function') profile.start(name);
      };
      const spanEnd = (name, extra) => {
         if (profile && typeof profile.end === 'function') profile.end(name, extra);
      };
      const touch = () => {
         if (profile && typeof profile.touch === 'function') profile.touch();
      };

      let dbNames = stableSort(
         await limit(() => fetchDbNames(dbFilter, bound || undefined)),
         compareBy(v => v, 1)
      );
      if (host && host.omitConfigDb === true) {
         // mongos cluster data (no local/metadata): user (+ admin) databases.
         // CSRS holds config; local.* is not gathered from the router.
         dbNames = dbNames.filter(name => name !== 'config' && name !== 'local');
      }
      mark('listDatabases', { "count": dbNames.length });
      const dbTotal = dbNames.length;
      dbPath.databases = dbNames.map(name => new DatabaseStats({
         "name": name,
         "shards": dbPath.shards
      }));

      const fillAllDbStats = () => mapPool(dbPath.databases, concurrency, async (database, i) => {
         paint(
            `${prefix}[cyan]dbStats[/]  ${i + 1}/${dbTotal}  ${database.name}`,
            { "force": i === 0 || i + 1 === dbTotal }
         );
         const t0 = Date.now();
         try {
            database.applyDbStats(await limit(() => fetchDbStats(database.name, bound || undefined)));
         } finally {
            if (profile && typeof profile.sampleDb === 'function')
               profile.sampleDb(database.name, Date.now() - t0);
         }
      });

      if (depth !== 'expanded') {
         spanStart('dbStats');
         await fillAllDbStats();
         spanEnd('dbStats', { "count": dbTotal });
         rollupDbPath(dbPath, dbPath.databases);
         rollupDbPathFree(dbPath);
         dbPath.gatherWarnings = collectGatherWarnings(dbPath);
         mark('summaryOnly');
         return dbPath;
      }

      paint(`${prefix}[cyan]dbStats+catalog[/]`, { "force": true });
      touch();
      const shardPrep = startShardKeyReads(session, limit);
      spanStart('dbStats');
      spanStart('catalogSnapshot');
      // Expanded: overlap $stats with $listCatalog try. Mongos consumes the
      // owner list in markPartialShardStats; other sessions leave shards off.
      // catalog:legacy skips the stage; auto still tries on shared-tier.
      const statsP = fillAllDbStats().then(() => {
         spanEnd('dbStats', { "count": dbTotal });
      });
      const catalogOpts = {
         "shards": bound ? session.isSharded() : isSharded(),
         "skipCluster": typeof __dbstatsLacksClusterMonitor !== 'undefined' && __dbstatsLacksClusterMonitor
      };
      const snapP = limit(() => (bound
         ? session.catalog(catalogMode, catalogOpts)
         : listCatalogSnapshot(catalogMode, catalogOpts)
      )).then(snapshot => {
         spanEnd('catalogSnapshot', {
            "builder": snapshot.builder || null,
            "fallback": snapshot.fallback === true,
            "entries": Array.isArray(snapshot.entries) ? snapshot.entries.length : 0
         });
         return snapshot;
      });
      const catalogSnapshot = (await Promise.all([statsP, snapP]))[1];
      touch();
      rollupDbPath(dbPath, dbPath.databases);

      const collStarted = Date.now();
      spanStart('collStats');
      const collRun = dbPath.openCollStats({
         concurrency,
         "handle": bound || undefined,
         gate,
         "onProgress": ({ database, done, inFlight, queued, total }) => {
            const n = Number.isFinite(+total) ? +total : 0;
            const elapsed = (Date.now() - collStarted) / 1000;
            const frac = n ? done / n : 1;
            const eta = (done > 0 && done < n)
               ? formatHudTime((elapsed / done) * (n - done))
               : '--';
            const pct = n ? (frac * 100).toFixed(0) : '100';
            const dbn = (database && database.name) || '';
            paint(
               `${prefix}[cyan]collStats[/] ${bar(frac)} ${done}/${n} ${pct}%  db=${dbn}  run=${inFlight} q=${queued}  ETA ${eta}`,
               { "force": done === 0 || done === n }
            );
         },
         "onDatabase": database => {
            database.collections = stableSort(database.collections || [], sortBy('collection'));
            for (const collection of database.collections) {
               collection.indexes = stableSort(collection.indexes || [], sortBy('index'));
            }
            rollupDatabase(database);
         }
      });
      try {
         await mapPool(dbPath.databases, concurrency, async (database, i) => {
            paint(
               `${prefix}[cyan]catalog[/]  ${i + 1}/${dbTotal}  ${database.name}`,
               { "force": i === 0 || i + 1 === dbTotal }
            );
            await listDatabaseCatalog(database, collFilter, acceptCollName, catalogSnapshot, session, gate);
            collRun.offer(database);
         });
      } catch (e) {
         await collRun.drain().catch(() => {});
         throw e;
      }
      const usedStage = dbPath.databases.some(
         d => d.catalogSource === 'listCatalog' || d.catalogSource === 'listClusterCatalog'
      );
      dbPath.catalogBuilder = usedStage ? catalogSnapshot.builder : 'legacy';
      dbPath.catalogFallback = catalogSnapshot.fallback === true
         || (catalogSnapshot.builder !== 'legacy' && !usedStage);
      if (catalogSnapshot.fallbackError) dbPath.catalogFallbackError = catalogSnapshot.fallbackError;
      mark('catalogPerDb', {
         "builder": dbPath.catalogBuilder,
         "fallback": dbPath.catalogFallback === true
      });
      await collRun.drain();
      const collTotal = dbPath.databases.reduce((n, d) => n + (d.collections || []).length, 0);

      paint(
         `${prefix}[cyan]collStats[/] ${bar(1)} ${collTotal}/${collTotal} 100%`,
         { "force": true }
      );
      spanEnd('collStats', { "n": collTotal, concurrency });

      // Index rows exist. Summary returns before this. The flag is identity;
      // formatCompaction still requires the 50% index helper.
      await annotateShardKeyIndexes(dbPath, session, shardPrep, limit);

      dbPath.databases = stableSort(dbPath.databases, sortBy('db'));
      rollupDbPath(dbPath, dbPath.databases);
      rollupDbPathFree(dbPath);
      dbPath.gatherWarnings = collectGatherWarnings(dbPath);
      mark('rollup');
      return dbPath;
   }

   function childPoolSize() {
      /*
       *  One driver cap for every remote member. Auto is 8 because each
       *  child is a mongod. A set output.concurrency replaces it. The
       *  connecting gather keeps statsConcurrency() (4 on mongos).
       */
      const n = +outputOptions.concurrency;
      if (Number.isFinite(n) && n > 0) return Math.floor(n);
      return 8;
   }

   function statsConcurrency(session) {
      const n = +outputOptions.concurrency;
      if (Number.isFinite(n) && n > 0) return Math.floor(n);
      const sharded = (session && typeof session.isSharded === 'function')
         ? session.isSharded()
         : isSharded();
      return sharded ? 4 : 8;
   }

   function viewlessTimeseries(session) {
      /*
       *  FCV 9.0 stores a time series as one namespace. db.stats().collections
       *  counts that name. Below FCV 9.0 the counted namespace is
       *  system.buckets.* and the timeseries name is an extra list entry.
       *  fCV() falls back to the binary on Atlas M0/Flex.
       *  A remote session reads that member's fCV.
       */
      if (session && typeof session.fCV === 'function') return session.fCV(9);
      return typeof fCV === 'function' && fCV(9);
   }

   function catalogSliceNeedsLegacy(database, slice, session) {
      /*
       *  Empty or collection-less slice while $stats reports collections/views:
       *  $listCatalog missed the DB (8.0 redaction of local/config, authz, or
       *  a viewful timeseries name without system.buckets). Fall back to
       *  listCollections. An FCV 9.0 timeseries row covers its ncollections
       *  entry.
       */
      const rows = Array.isArray(slice) ? slice : [];
      const viewless = viewlessTimeseries(session);
      const hasCollection = rows.some(e => e && (
         e.type === 'collection' || (viewless && e.type === 'timeseries')
      ));
      const hasView = rows.some(e => e && e.type === 'view');
      const ncoll = database.ncollections;
      const nviews = database.nviews;
      const expectsColl = (typeof ncoll === 'number' && ncoll > 0)
         || (isShardCountArray(ncoll) && ncoll.some(n => +n > 0));
      const expectsView = (typeof nviews === 'number' && nviews > 0)
         || (isShardCountArray(nviews) && nviews.some(n => +n > 0));
      if (expectsColl && !hasCollection) return true;
      if (expectsView && !hasView && !hasCollection) return true;
      return false;
   }

   function catalogCollectionShell(database, info = {}) {
      return CollectionStats.catalogEntry({
         "name": info.name,
         "type": info.type,
         "dbName": database.name,
         "shards": info.shards
      });
   }

   function applyCatalogSlice(database, slice, collFilter, acceptCollName, builder, session) {
      const rows = (slice || []).filter(
         e => e && e.name && collFilter.test(e.name) && acceptCollName(e)
      );
      const collections = rows
         .filter(e => e.type === 'collection' || e.type === 'timeseries')
         .map(e => catalogCollectionShell(database, e));
      const views = rows.filter(e => e.type === 'view');
      database.collections = stableSort(collections, compareBy('name', 1));
      database.listedCollectionCount = countListedCollections(database.collections, session);
      database.views = stableSort(views.map(v => new ViewRef(v)), sortBy('view'));
      database.catalogSource = builder;
   }

   async function mergeSystemCollectionInfos(database, collFilter, acceptCollName, session, gate) {
      /*
       *  8.0+ collectionless $listCatalog hides system.* (except system.js /
       *  system.buckets.*) from non-internal users. Merge those names from
       *  one listCollections so listedCollectionCount still matches $stats.
       */
      const systemName = /^(system\.|replset\.)/;
      try {
         const infos = await (typeof gate === 'function' ? gate(() => fetchCollectionInfos(
            database.name,
            { "name": systemName },
            { "nameOnly": true, "authorizedCollections": true },
            session && session.db
         )) : fetchCollectionInfos(
            database.name,
            { "name": systemName },
            { "nameOnly": true, "authorizedCollections": true },
            session && session.db
         ));
         const extra = (infos || []).filter(
            c => c && c.name && collFilter.test(c.name) && acceptCollName(c)
         );
         const byColl = new Map((database.collections || []).map(c => [c.name, c]));
         const byView = new Map((database.views || []).map(v => [v.name, v]));
         for (const row of extra) {
            if (row.type === 'view') {
               if (!byView.has(row.name)) byView.set(row.name, new ViewRef(row));
            } else if (!byColl.has(row.name)) {
               byColl.set(row.name, catalogCollectionShell(database, row));
            }
         }
         database.collections = stableSort([...byColl.values()], compareBy('name', 1));
         database.listedCollectionCount = countListedCollections(database.collections, session);
         database.views = stableSort([...byView.values()], sortBy('view'));
      } catch (_) { /* keep snapshot collections */ }
   }

   async function listDatabaseCatalogLegacy(database, collFilter, acceptCollName, session, gate) {
      try {
         const infos = await (typeof gate === 'function' ? gate(() => fetchCollectionInfos(
            database.name,
            { "name": collFilter },
            { "nameOnly": true, "authorizedCollections": true },
            session && session.db
         )) : fetchCollectionInfos(
            database.name,
            { "name": collFilter },
            { "nameOnly": true, "authorizedCollections": true },
            session && session.db
         ));
         const rows = (infos || []).filter(c => c && c.name && acceptCollName(c));
         database.collections = stableSort(
            rows.filter(c => c.type !== 'view').map(c => catalogCollectionShell(database, c)),
            compareBy('name', 1)
         );
         database.listedCollectionCount = countListedCollections(database.collections, session);
         database.views = stableSort(
            rows.filter(c => c.type === 'view').map(v => new ViewRef(v)),
            sortBy('view')
         );
      } catch (e) {
         database.collections = [];
         database.listedCollectionCount = 0;
         database.views = [];
         database.catalogError = commandErrorMessage(e);
      }
      database.catalogSource = 'legacy';
   }

   async function listDatabaseCatalog(database, collFilter, acceptCollName, catalogSnapshot, session, gate) {
      const builder = (catalogSnapshot && catalogSnapshot.builder) || 'legacy';
      const slice = (builder !== 'legacy' && catalogSnapshot && catalogSnapshot.byDb)
         ? (catalogSnapshot.byDb[database.name] || [])
         : null;
      const onEight = (session && typeof session.serverVer === 'function')
         ? session.serverVer(8)
         : (typeof serverVer === 'function' && serverVer(8));

      if (slice && !catalogSliceNeedsLegacy(database, slice, session)) {
         applyCatalogSlice(database, slice, collFilter, acceptCollName, builder, session);
         if (builder === 'listCatalog' && onEight) {
            await mergeSystemCollectionInfos(database, collFilter, acceptCollName, session, gate);
         }
         return;
      }

      await listDatabaseCatalogLegacy(database, collFilter, acceptCollName, session, gate);
   }

   function sumNullable(values) {
      /*
       *  Sum numbers; any null/undefined → null (unknown free-space poisons the parent)
       */
      if (!values.length) return 0;
      if (values.some(v => v == null)) return null;
      return values.reduce((a, b) => a + b, 0);
   }

   function sumKnown(values) {
      /*
       *  Sum measured free-space; skip null/NaN (lower bound, not an empty free list)
       */
      const known = values.filter(v => freeStorageKnown(v)).map(v => +v);
      if (!known.length) return null;
      return known.reduce((a, b) => a + b, 0);
   }

   function isUnauthorizedCollection(collection = {}) {
      return /\(unauthorized\)\s*$/.test(collection.name || '');
   }

   function isUnavailableCollection(collection = {}) {
      return /\(unavailable\)\s*$/.test(collection.name || '');
   }

   function catalogName(collection = {}) {
      return String(collection.name || '').replace(/\s*\((unauthorized|unavailable)\)\s*$/, '');
   }

   function finiteKeyNumber(value) {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null;
      if (value && typeof value.toNumber === 'function') {
         const n = value.toNumber();
         return typeof n === 'number' && Number.isFinite(n) ? n : null;
      }
      return null;
   }

   function shardKeyElementEqual(a, b) {
      /*
       *  Simple BSON compare for index directions. 1 and 1.0 match.
       *  1 and -1 do not. "hashed" stays a string.
       */
      const na = finiteKeyNumber(a);
      const nb = finiteKeyNumber(b);
      if (na != null || nb != null) return na === nb;
      return a === b;
   }

   function shardKeyPatternIsHashed(shardKey) {
      return Object.keys(shardKey || {}).some(field => shardKey[field] === 'hashed');
   }

   function shardKeyIsPrefix(indexKey, shardKey) {
      /*
       *  shardKey.isPrefixOf(indexKey): same field names, in order, and the
       *  same BSON values. {a: 1} is not a prefix of {a: -1} or {a: "hashed"}.
       */
      const shardFields = Object.keys(shardKey || {});
      if (!shardFields.length) return false;
      const indexFields = Object.keys(indexKey || {});
      if (indexFields.length < shardFields.length) return false;
      for (let i = 0; i < shardFields.length; i++) {
         if (indexFields[i] !== shardFields[i]) return false;
         if (!shardKeyElementEqual(indexKey[indexFields[i]], shardKey[shardFields[i]])) return false;
      }
      return true;
   }

   function collationIsEmpty(collation) {
      if (collation == null) return true;
      if (typeof collation !== 'object' || Array.isArray(collation)) return false;
      return Object.keys(collation).length === 0;
   }

   function indexSupportsShardKey(entry, shardKey, requireSingleKey) {
      /*
       *  isCompatibleWithShardKey. Partial, sparse, and any non-empty
       *  collation are out. requireSingleKey rejects multikey.
       */
      const spec = entry && entry.spec;
      if (!spec || !spec.key || typeof spec.key !== 'object' || Array.isArray(spec.key)) return false;
      if (entry.ready === false) return false;
      if (spec.partialFilterExpression != null) return false;
      if (spec.sparse === true) return false;
      if (!shardKeyIsPrefix(spec.key, shardKey)) return false;
      if (!collationIsEmpty(spec.collation)) return false;
      if (entry.multikey === true) return requireSingleKey !== true;
      return true;
   }

   function clusteredFieldName(clusteredIndex) {
      /*
       *  clusteredIndex: true is the legacy {_id: 1} form.
       */
      if (clusteredIndex === true) return '_id';
      if (!clusteredIndex || typeof clusteredIndex !== 'object' || Array.isArray(clusteredIndex)) return null;
      const key = clusteredIndex.key;
      if (!key || typeof key !== 'object' || Array.isArray(key)) return null;
      const fields = Object.keys(key);
      return fields.length === 1 ? fields[0] : null;
   }

   function clusteredCoversShardKey(clusteredIndex, shardKey) {
      /*
       *  matchesClusterKey. One numeric shard-key field, same name as the
       *  cluster key. Direction is not compared. "hashed" does not match.
       */
      const field = clusteredFieldName(clusteredIndex);
      if (!field) return false;
      const shardFields = Object.keys(shardKey || {});
      if (shardFields.length !== 1 || shardFields[0] !== field) return false;
      return finiteKeyNumber(shardKey[field]) != null;
   }

   function versionAt(session) {
      if (session && typeof session.serverVer === 'function') return (ver) => session.serverVer(ver);
      if (typeof serverVer === 'function') return (ver) => serverVer(ver);
      return () => false;
   }

   function hashedShardKeyIndexIsDroppable(at) {
      /*
       *  Hashed shard-key indexes may be dropped from 6.0.12, 7.0.3, and
       *  8.0 on. Test the major before the patch: 7.0.0 is not 6.0.12.
       *  5.0.22 is outside the FCV 6 gate, so this helper never sees it.
       *  at is session.serverVer or the free serverVer.
       */
      if (typeof at !== 'function') return false;
      if (at(8)) return true;
      if (at(7)) return at('7.0.3');
      if (at(6)) return at('6.0.12');
      return false;
   }

   function lastShardKeyIndexNames(entries, shardKey, clusteredIndex, at) {
      /*
       *  isLastNonHiddenRangedShardKeyIndex. The candidate may be multikey
       *  or hidden. An alternative is another ready, non-hidden index.
       *  7.0+ requires that alternative to be single-key. 6.0 still counts
       *  a multikey prefix, and dropIndexes accepts the drop.
       *  A clustered cluster-key match is an alternative for every index,
       *  so no secondary is last. A droppable hashed key marks nothing.
       */
      if (!shardKey || typeof shardKey !== 'object') return [];
      if (shardKeyPatternIsHashed(shardKey) && hashedShardKeyIndexIsDroppable(at)) return [];
      if (clusteredCoversShardKey(clusteredIndex, shardKey)) return [];
      const list = Array.isArray(entries) ? entries : [];
      const requireSingleKey = typeof at === 'function' && at(7);
      const names = [];
      for (const entry of list) {
         const name = entry && entry.spec && entry.spec.name;
         if (typeof name !== 'string' || !name) continue;
         if (entry.ready === false) continue;
         if (!indexSupportsShardKey(entry, shardKey, false)) continue;
         const alternative = list.some(other => {
            if (!other || !other.spec || other.spec.name === name) return false;
            if (other.ready === false) return false;
            if (other.spec.hidden === true) return false;
            return indexSupportsShardKey(other, shardKey, requireSingleKey);
         });
         if (!alternative) names.push(name);
      }
      return names;
   }

   function catalogIndexEntry(row) {
      if (!row || !row.spec || typeof row.spec !== 'object') return null;
      if (!row.spec.key || typeof row.spec.key !== 'object' || Array.isArray(row.spec.key)) return null;
      return {
         "spec": row.spec,
         "ready": row.ready !== false,
         "multikey": row.multikey === true
      };
   }

   function catalogShardKeyIndexRow(doc) {
      if (!doc || typeof doc !== 'object') return null;
      if (String(doc.type || '') === 'view') return null;
      const dbName = doc.db != null ? String(doc.db) : '';
      const name = doc.name != null ? String(doc.name) : '';
      let ns = doc.ns != null ? String(doc.ns) : '';
      if (!ns && dbName && name) ns = `${dbName}.${name}`;
      if (!ns) return null;
      const md = (doc.md && typeof doc.md === 'object') ? doc.md : {};
      const options = (md.options && typeof md.options === 'object') ? md.options : {};
      const indexes = Array.isArray(md.indexes)
         ? md.indexes.map(catalogIndexEntry).filter(Boolean)
         : [];
      return {
         ns,
         indexes,
         "clusteredIndex": options.clusteredIndex
      };
   }

   function sessionDb(session) {
      return (session && session.db && typeof session.db.getSiblingDB === 'function')
         ? session.db
         : db;
   }

   async function readShardKeyPatterns(session) {
      /*
       *  config.collections on mongos and the CSRS. config.cache.collections
       *  on a shard mongod. Empty on an unsharded replica set. A miss keeps
       *  the rebuild label and adds no warning.
       *  A remote session reads that member.
       */
      const target = sessionDb(session);
      const keys = new Map();
      const pull = async (collName) => {
         try {
            const docs = await drainAggCursor(
               target.getSiblingDB('config').getCollection(collName).find({}, { "_id": 1, "key": 1 })
            );
            for (const doc of docs) {
               if (!doc || typeof doc._id !== 'string' || !doc._id) continue;
               if (!doc.key || typeof doc.key !== 'object' || Array.isArray(doc.key)) continue;
               if (!Object.keys(doc.key).length) continue;
               if (!keys.has(doc._id)) keys.set(doc._id, doc.key);
            }
         } catch (_) { /* unauthorized or missing */ }
      };
      await pull('collections');
      await pull('cache.collections');
      return keys;
   }

   async function readShardKeyCatalog(session) {
      /*
       *  One $listCatalog of index specs. The caller keeps the rows it
       *  needs. 8.0 hides some system namespaces; those fall through to
       *  getIndexes. getIndexes has no multikey flag, so those entries are
       *  not multikey and a second prefix stays rebuild.
       */
      const target = sessionDb(session);
      const byNs = new Map();
      try {
         const docs = await drainAggCursor(
            target.getSiblingDB('admin').aggregate([
               { "$listCatalog": {} },
               {
                  "$project": {
                     "db": 1,
                     "name": 1,
                     "ns": 1,
                     "type": 1,
                     "md.indexes.spec": 1,
                     "md.indexes.ready": 1,
                     "md.indexes.multikey": 1,
                     "md.options.clusteredIndex": 1
                  }
               }
            ], catalogAggOptions("run by dbstats.js shard-key indexes", session && session.db))
         );
         for (const doc of docs) {
            const row = catalogShardKeyIndexRow(doc);
            if (!row || byNs.has(row.ns)) continue;
            byNs.set(row.ns, row);
         }
      } catch (_) { /* getIndexes covers a denied or mongos stage */ }
      return byNs;
   }

   async function fillMissingShardKeyIndexes(byNs, namespaces, session, limit) {
      /*
       *  Driver listIndexes for namespaces the catalog scan did not return.
       *  A stored namespace is not read again, including an empty index list
       *  on a clustered collection. listIndexes has no multikey flag, so
       *  those entries are not multikey and a second prefix stays rebuild.
       *  Shell getIndexes stays the synchronous helper.
       */
      const run = (typeof limit === 'function') ? limit : (fn => fn());
      const target = sessionDb(session);
      const missing = [];
      for (const ns of namespaces) {
         if (!byNs.has(ns)) missing.push(ns);
      }
      if (!missing.length) return byNs;
      await mapPool(missing, statsConcurrency(session), async (ns) => {
         const dot = ns.indexOf('.');
         if (dot < 1) return;
         const dbName = ns.slice(0, dot);
         const collName = ns.slice(dot + 1);
         try {
            const dbHandle = target.getSiblingDB(dbName);
            const infos = await run(() => fetchCollectionInfos(
               dbName,
               { "name": collName },
               { "nameOnly": false, "authorizedCollections": true },
               dbHandle
            ));
            const info = Array.isArray(infos)
               ? infos.find(row => row && row.name === collName)
               : null;
            const clusteredIndex = info && info.options ? info.options.clusteredIndex : undefined;
            const raw = await run(() => fetchIndexSpecs(dbHandle, collName));
            const indexes = (Array.isArray(raw) ? raw : []).map(spec => ({
               "spec": (spec && typeof spec === 'object') ? spec : {},
               "ready": true,
               "multikey": false
            }));
            byNs.set(ns, { ns, indexes, clusteredIndex });
         } catch (_) { /* leave this namespace unmarked */ }
      });
      return byNs;
   }

   function startShardKeyReads(session, limit) {
      /*
       *  FCV 6.0+ only. The config finds and the index $listCatalog start
       *  now and share the driver gate. getIndexes stays after the pools.
       *  A remote session reads that member. limit runs the call inside the
       *  gate when this gather has one.
       */
      const run = (typeof limit === 'function') ? limit : (fn => fn());
      const fcvAt = (session && typeof session.fCV === 'function')
         ? (ver) => session.fCV(ver)
         : (ver) => (typeof fCV === 'function' && fCV(ver));
      if (!fcvAt(6)) return null;
      const patternsP = run(() => readShardKeyPatterns(session));
      const catalogP = patternsP.then(keys => {
         if (!keys || !keys.size) return new Map();
         return run(() => readShardKeyCatalog(session));
      });
      catalogP.catch(() => {});
      return { "at": versionAt(session), patternsP, catalogP };
   }

   async function annotateShardKeyIndexes(dbPath, session, prep, limit) {
      /*
       *  FCV 6.0+ only. Pre-6.0 keeps rebuild. Exact namespace match.
       *  A timeseries view versus system.buckets is a miss.
       *  A remote session reads that member's fCV and config.
       *  prep is the early read from startShardKeyReads. Omitted, the reads
       *  start here.
       */
      const ready = (prep === undefined) ? startShardKeyReads(session) : prep;
      if (!ready) return;
      const at = ready.at;
      const shardKeys = await ready.patternsP;
      const specs = await ready.catalogP;
      if (!shardKeys || !shardKeys.size) return;

      const wanted = new Set();
      for (const database of dbPath.databases || []) {
         for (const collection of database.collections || []) {
            const name = catalogName(collection);
            if (!name) continue;
            const ns = `${database.name}.${name}`;
            if (shardKeys.has(ns)) wanted.add(ns);
         }
      }
      if (!wanted.size) return;

      await fillMissingShardKeyIndexes(specs, wanted, session, limit);
      for (const database of dbPath.databases || []) {
         for (const collection of database.collections || []) {
            const ns = `${database.name}.${catalogName(collection)}`;
            const spec = specs.get(ns);
            const shardKey = shardKeys.get(ns);
            if (!spec || !shardKey) continue;
            const last = new Set(lastShardKeyIndexNames(spec.indexes, shardKey, spec.clusteredIndex, at));
            if (!last.size) continue;
            for (const index of collection.indexes || []) {
               if (last.has(index.name)) index.shardKeyIndex = true;
            }
         }
      }
   }

   function collectGatherWarnings(dbPath) {
      const warnings = [];
      for (const database of dbPath.databases || []) {
         if (database.statsError) {
            warnings.push({
               "code": database.unauthorized ? 'dbStatsUnauthorized' : 'dbStatsFailed',
               "db": database.name,
               "message": String(database.statsError)
            });
         }
         if (database.catalogError) {
            warnings.push({
               "code": 'catalogFailed',
               "db": database.name,
               "message": String(database.catalogError)
            });
         }
         for (const collection of database.collections || []) {
            if (!isUnavailableCollection(collection)) continue;
            warnings.push({
               "code": 'collStatsFailed',
               "ns": `${database.name}.${catalogName(collection)}`,
               "message": String(collection.statsError || 'collStats failed')
            });
         }
      }
      return warnings;
   }

   function isMatchAllNameFilter(re) {
      if (re == null) return true;
      const src = (re instanceof RegExp) ? re.source : String(re);
      return src === '.+' || src === '.*' || src === '^.+$' || src === '^.*$';
   }

   function catalogFilterRestricts() {
      if (!isMatchAllNameFilter(filterOptions.collection)) return true;
      const mode = normalizeSystemFilter(filterOptions.system);
      return mode === 'exclude' || mode === 'only';
   }

   function countListedCollections(infos = [], session) {
      /*
       *  Compare to $stats.collections. Below FCV 9.0 a timeseries name is
       *  extra (system.buckets.* is the counted collection). On FCV 9.0 the
       *  timeseries name is that collection.
       */
      const countTimeseries = viewlessTimeseries(session);
      return (infos || []).reduce((n, c) => {
         if (!c) return n;
         if (!countTimeseries && c.type === 'timeseries') return n;
         return n + 1;
      }, 0);
   }

   function catalogCoverageComplete(database) {
      /*
       *  Fetched collections cover the database the table is claiming to subtotal.
       *  Sharded ncollections is a per-shard array (not unique NS) — skip the count check.
       *  Compare $stats.collections to listedCollectionCount, not to
       *  collections.length. Below FCV 9.0 that count omits timeseries names.
       */
      if (database.catalogError) return false;
      if (catalogFilterRestricts()) return false;
      const collections = database.collections || [];
      if (collections.some(c => isUnauthorizedCollection(c) || isUnavailableCollection(c))) return false;
      const ncoll = database.ncollections;
      const listed = Number.isFinite(+database.listedCollectionCount)
         ? +database.listedCollectionCount
         : collections.length;
      if (typeof ncoll === 'number' && Number.isFinite(ncoll) && listed !== ncoll) return false;
      return true;
   }

   function collectionIndexFreeBytes(collection) {
      if (isUnauthorizedCollection(collection) || isUnavailableCollection(collection)) return null;
      if (freeStorageKnown(collection.totalIndexBytesReusable)) return +collection.totalIndexBytesReusable;
      const indexes = collection.indexes || [];
      if (!indexes.length) return (+collection.nindexes === 0) ? 0 : null;
      return sumKnown(indexes.map(idx => idx.freeStorageSize));
   }

   function collectionIndexFreeComplete(collection) {
      if (isUnauthorizedCollection(collection) || isUnavailableCollection(collection)) return false;
      if (collection.totalIndexBytesReusableComplete === false) return false;
      if (freeStorageKnown(collection.totalIndexBytesReusable)) return true;
      const indexes = collection.indexes || [];
      if (!indexes.length) return +collection.nindexes === 0;
      return indexes.every(idx => freeStorageKnown(idx.freeStorageSize) && idx.freeStorageComplete !== false);
   }

   function tagDbStatsFree(database) {
      database.freeStorageSizeSource = freeStorageKnown(database.freeStorageSize) ? 'dbStats' : 'unknown';
      database.freeStorageComplete = database.freeStorageSizeSource === 'dbStats';
      database.totalIndexBytesReusableSource = freeStorageKnown(database.totalIndexBytesReusable) ? 'dbStats' : 'unknown';
      database.totalIndexBytesReusableComplete = database.totalIndexBytesReusableSource === 'dbStats';
   }

   function rollupDatabaseFreeFromCollStats(database) {
      /*
       *  db.stats() free-space is untrusted on this tier; sum collection WT.
       */
      const collections = database.collections || [];
      const coverage = catalogCoverageComplete(database);

      const collFree = collections.map(c => c.freeStorageSize);
      const collRolled = sumKnown(collFree);
      if (collRolled != null) {
         database.freeStorageSize = collRolled;
         database.freeStorageSizeSource = 'collStatsRollup';
         database.freeStorageComplete = coverage && collections.length > 0
            && collFree.every(freeStorageKnown)
            && collections.every(c => c.freeStorageComplete !== false);
      } else {
         database.freeStorageSize = null;
         database.freeStorageSizeSource = 'unknown';
         database.freeStorageComplete = false;
      }

      const idxFree = collections.map(collectionIndexFreeBytes);
      const idxRolled = sumKnown(idxFree);
      if (idxRolled != null) {
         database.totalIndexBytesReusable = idxRolled;
         database.totalIndexBytesReusableSource = 'collStatsRollup';
         database.totalIndexBytesReusableComplete = coverage
            && collections.length > 0
            && collections.every(collectionIndexFreeComplete)
            && collections.every(c => c.totalIndexBytesReusableComplete !== false);
      } else {
         database.totalIndexBytesReusable = null;
         database.totalIndexBytesReusableSource = 'unknown';
         database.totalIndexBytesReusableComplete = false;
      }
   }

   function collectionIndexCount(collection) {
      if (Array.isArray(collection.indexes)) return collection.indexes.length;
      return +collection.nindexes || 0;
   }

   function dbStatsSizesTrusted(database) {
      /*
       *  $stats returned a real db.stats() document. Stubs (authz / command
       *  failure) are not a size measurement — listed collections are.
       */
      return !database.statsError && database.unauthorized !== true;
   }

   function rollupDatabaseFromCollections(database) {
      /*
       *  Fallback when $stats is unusable. Listed collections are a lower
       *  bound.
       */
      const collections = database.collections || [];
      const views = database.views || [];
      database.dataSize = collections.reduce((s, c) => s + (+c.dataSize || 0), 0);
      database.storageSize = collections.reduce((s, c) => s + (+c.storageSize || 0), 0);
      database.objects = collections.reduce((s, c) => s + (+c.objects || 0), 0);
      database.orphans = collections.reduce((s, c) => s + (+c.orphans || 0), 0);
      database.totalIndexSize = collections.reduce((s, c) => s + (+c.totalIndexSize || 0), 0);
      database.ncollections = collections.length;
      database.nviews = views.length;
      database.namespaces = collections.length + views.length;
      const nidx = collections.reduce((s, c) => s + collectionIndexCount(c), 0);
      database.nindexes = nidx;
      rollupDatabaseFreeFromCollStats(database);
      database.freeStorageComplete = false;
      database.totalIndexBytesReusableComplete = false;
   }

   function rollupDatabase(database) {
      /*
       *  Prefer $stats sizes whenever the command succeeded — including when
       *  the collection list is incomplete (filter / authz / ncollections
       *  mismatch). M0/Flex still rolls free from $collStats (lower bound if
       *  listing holes). $stats stubs fall back to collection sums.
       */
      const coverage = catalogCoverageComplete(database);
      database.catalogCoverageComplete = coverage;

      if (!dbStatsSizesTrusted(database)) {
         rollupDatabaseFromCollections(database);
         return;
      }
      if (hidesDbStatsFreeStorage()) {
         rollupDatabaseFreeFromCollStats(database);
         if (!coverage) {
            database.freeStorageComplete = false;
            database.totalIndexBytesReusableComplete = false;
         }
         return;
      }
      tagDbStatsFree(database);
   }

   function rollupDatabaseFree(database) {
      rollupDatabase(database);
   }

   function applyFreeStorageRollup(dbPath) {
      (dbPath.databases || []).forEach(rollupDatabase);
      rollupDbPath(dbPath, dbPath.databases || []);
      return rollupDbPathFree(dbPath);
   }

   function rollupDbPathFree(dbPath) {
      /*
       *  db.stats() wins when it is a real measurement (dedicated / self-managed).
       *  Atlas M0/Flex (and serverless) hide db-level reusable bytes — roll up
       *  collection WT $collStats as a lower bound (authz / filters may omit NS).
       */
      const databases = dbPath.databases || [];
      if (!databases.length) {
         dbPath.catalogCoverageComplete = true;
         return dbPath;
      }

      const dbFrees = databases.map(d => d.freeStorageSize);
      const allDbStatsFree = databases.every(d => d.freeStorageSizeSource === 'dbStats');
      const anyCollFree = databases.some(d => d.freeStorageSizeSource === 'collStatsRollup');
      if (allDbStatsFree) {
         dbPath.freeStorageSize = dbFrees.reduce((a, b) => a + +b, 0);
         dbPath.freeStorageSizeSource = 'dbStats';
         dbPath.freeStorageComplete = true;
      } else if (dbFrees.some(freeStorageKnown)) {
         dbPath.freeStorageSize = sumKnown(dbFrees);
         dbPath.freeStorageSizeSource = anyCollFree ? 'collStatsRollup' : 'dbStats';
         dbPath.freeStorageComplete = databases.every(d => d.freeStorageComplete && freeStorageKnown(d.freeStorageSize));
      } else {
         dbPath.freeStorageSize = null;
         dbPath.freeStorageSizeSource = 'unknown';
         dbPath.freeStorageComplete = false;
      }

      const dbIdx = databases.map(d => d.totalIndexBytesReusable);
      const allDbStatsIdx = databases.every(d => d.totalIndexBytesReusableSource === 'dbStats');
      const anyCollIdx = databases.some(d => d.totalIndexBytesReusableSource === 'collStatsRollup');
      if (allDbStatsIdx) {
         dbPath.totalIndexBytesReusable = dbIdx.reduce((a, b) => a + +b, 0);
         dbPath.totalIndexBytesReusableSource = 'dbStats';
         dbPath.totalIndexBytesReusableComplete = true;
      } else if (dbIdx.some(freeStorageKnown)) {
         dbPath.totalIndexBytesReusable = sumKnown(dbIdx);
         dbPath.totalIndexBytesReusableSource = anyCollIdx ? 'collStatsRollup' : 'dbStats';
         dbPath.totalIndexBytesReusableComplete = databases.every(
            d => d.totalIndexBytesReusableComplete && freeStorageKnown(d.totalIndexBytesReusable)
         );
      } else {
         dbPath.totalIndexBytesReusable = null;
         dbPath.totalIndexBytesReusableSource = 'unknown';
         dbPath.totalIndexBytesReusableComplete = false;
      }
      dbPath.catalogCoverageComplete = databases.every(d => d.catalogCoverageComplete !== false);
      return dbPath;
   }

   function sumPerShard(arrays, nShards) {
      const zeros = Array(nShards).fill(0);
      return arrays.reduce(
         (acc, arr) => acc.map((v, i) => v + (+((arr && arr[i]) || 0))),
         zeros
      );
   }

   function countTotal(v) {
      if (Array.isArray(v)) return v.reduce((s, x) => s + (+x || 0), 0);
      return +v || 0;
   }

   function rollupDbPath(dbPath, databases = []) {
      /*
       *  Aggregate database metas into dbPath totals (sharded arrays or scalars).
       *  Empty catalog: sharded → zero-filled per-shard arrays; unsharded → leave DbPathStats defaults.
       *  freeStorageSize / totalIndexBytesReusable here follow $stats; rollupDbPathFree
       *  revises them after per-DB $collStats (M0/Flex free; collection-sum only when $stats failed).
       */
      const nShards = dbPath.shards.length;
      if (!databases.length) {
         if (nShards > 0) {
            const zeros = Array(nShards).fill(0);
            dbPath.ncollections = zeros;
            dbPath.nviews = zeros.slice();
            dbPath.namespaces = zeros.slice();
            dbPath.nindexes = zeros.slice();
         }
         return dbPath;
      }
      const shardCounts = nShards > 0 && databases.every(d =>
         Array.isArray(d.ncollections) && Array.isArray(d.nviews) && Array.isArray(d.namespaces)
         && Array.isArray(d.nindexes)
      );
      if (shardCounts) {
         dbPath.ncollections = sumPerShard(databases.map(d => d.ncollections), nShards);
         dbPath.nviews = sumPerShard(databases.map(d => d.nviews), nShards);
         dbPath.namespaces = sumPerShard(databases.map(d => d.namespaces), nShards);
         dbPath.nindexes = sumPerShard(databases.map(d => d.nindexes), nShards);
      } else {
         dbPath.ncollections = databases.reduce((s, d) => s + countTotal(d.ncollections), 0);
         dbPath.nviews = databases.reduce((s, d) => s + countTotal(d.nviews), 0);
         dbPath.namespaces = databases.reduce((s, d) => s + countTotal(d.namespaces), 0);
         dbPath.nindexes = databases.reduce(
            (s, d) => s + countTotal(d.nindexes), 0
         );
      }
      dbPath.dataSize = databases.reduce((s, d) => s + d.dataSize, 0);
      dbPath.storageSize = databases.reduce((s, d) => s + d.storageSize, 0);
      dbPath.objects = databases.reduce((s, d) => s + d.objects, 0);
      dbPath.orphans = databases.reduce((s, d) => s + d.orphans, 0);
      dbPath.totalIndexSize = databases.reduce((s, d) => s + d.totalIndexSize, 0);
      dbPath.freeStorageSize = sumNullable(databases.map(d => d.freeStorageSize));
      dbPath.totalIndexBytesReusable = sumNullable(databases.map(d => d.totalIndexBytesReusable));
      const fs = pickDbPathFilesystem(databases);
      dbPath.fsUsedSize = fs.used;
      dbPath.fsTotalSize = fs.total;
      return dbPath;
   }

   function pickDbPathFilesystem(databases = []) {
      /*
       *  db.stats() fsUsedSize/fsTotalSize are the mongod volume, repeated
       *  on every database. Take the first complete pair. Do not sum.
       */
      for (const database of databases) {
         const used = toNullableBytes(database && database.fsUsedSize);
         const total = toNullableBytes(database && database.fsTotalSize);
         if (used != null && total != null && total > 0) return { used, total };
      }
      return { "used": null, "total": null };
   }

   function compareBy(keyOrGetter, dir = 1) {
      /*
       *  Comparator factory: string key or getter, dir 1|-1. Null/non-finite numerics sort last.
       */
      const get = (typeof keyOrGetter === 'function') ? keyOrGetter : (o => o[keyOrGetter]);
      return (a, b) => {
         const av = get(a), bv = get(b);
         if (typeof av === 'string' && typeof bv === 'string')
            return dir * av.localeCompare(bv);
         const an = (av == null) ? NaN : +av, bn = (bv == null) ? NaN : +bv;
         const aOk = Number.isFinite(an), bOk = Number.isFinite(bn);
         if (aOk && bOk) return dir * (an - bn);
         if (aOk !== bOk) return aOk ? -1 : 1; // finite before null/NaN
         if (av == null && bv == null) return 0;
         return dir * String(av).localeCompare(String(bv));
      };
   }

   function stableSort(arr, cmp) {
      /*
       *  Non-mutating sort: toSorted on mongosh 2+, copy+.sort otherwise.
       */
      if (!Array.isArray(arr)) return arr;
      return shellVer(2.0) ? arr.toSorted(cmp) : arr.slice().sort(cmp);
   }

   function sortBy(type) {
      /*
       *  Resolve options.sort[type] → comparator (first non-zero key wins).
       *  reuse / idxReuse are free/storage ratios. compaction is the
       *  compact/rebuild/resync/wait rank (N/A last).
       */
      const sortByType = sortOptions[type] || {};
      const sortKey = Object.keys(sortByType).find(key => sortByType[key] !== 0) || 'name';
      const dir = sortByType[sortKey] === -1 ? -1 : 1;
      const indexRow = type === 'index';
      const getters = {
         "name": o => o.name,
         "namespace": o => o.namespace,
         "dataSize": o => o.dataSize,
         "storageSize": o => o.storageSize,
         "freeStorageSize": o => o.freeStorageSize,
         "idxDataSize": o => {
            const free = indexRow ? o.freeStorageSize : o.totalIndexBytesReusable;
            const storage = indexRow ? o.storageSize : o.totalIndexSize;
            if (!freeStorageKnown(free)) return null;
            return +storage - +free;
         },
         "idxStorageSize": o => indexRow ? o.storageSize : o.totalIndexSize,
         "idxFreeStorageSize": o => indexRow ? o.freeStorageSize : o.totalIndexBytesReusable,
         "objects": o => o.objects,
         "reuse": o => jsonReuse(o.freeStorageSize, o.storageSize),
         "idxReuse": o => jsonReuse(o.totalIndexBytesReusable, o.totalIndexSize),
         "compression": o => o.compression,
         "compaction": o => compactionSortKey(o, type)
      };

      return compareBy(getters[sortKey] || getters.name, dir);
   }

   function topologyDepth() {
      /*
       *  One gather+printer depth. Cluster kind selects the walk.
       *  replica / sharded / output.topology alias topology.depth.
       */
      if (String(outputOptions.topology || '').toLowerCase() === 'expanded') return 'expanded';
      return resolveTopologyDepth(topologyOptions);
   }

   function topologyDepthExpanded() {
      return topologyDepth() === 'expanded';
   }

   function isConfigSvrNode(node = {}) {
      return node.configsvr === true
         || (Array.isArray(node.shards) && node.shards.length === 1 && node.shards[0] === 'config');
   }

   function markMongosClusterData(topology) {
      /*
       *  When CSRS members are in the walk, mongos totals are
       *  cluster data (no local/metadata). discover:false keeps config
       *  on the router row.
       */
      if (!topology || topologyOptions.discover === false) return;
      const connecting = topology.connecting;
      if (!connecting || connecting.proc !== 'mongos') return;
      const hasCsrs = ((topology.nodes || []).some(node =>
         node && isConfigSvrNode(node) && node.connecting !== true
      ));
      if (!hasCsrs) return;
      connecting.omitConfigDb = true;
      connecting.dbPath = 'cluster data';
   }

   function currentAuthUser() {
      try {
         const cs = db.adminCommand({ "connectionStatus": 1 });
         const users = (cs && cs.authInfo && cs.authInfo.authenticatedUsers) || [];
         const u = users[0];
         if (!u || !u.user) return null;
         return { "user": u.user, "db": u.db || 'admin' };
      } catch (_) {
         return null;
      }
   }

   function hasDirectShardOperationsRole(roles = []) {
      return (roles || []).some(r => r && r.role === 'directShardOperations');
   }

   function directShardRoleHost(node) {
      const host = node && node.instance;
      if (!host || host === 'sharded' || host === 'serverless' || host === 'sharedTier') return '';
      if (node.connecting === true || node.proc === 'mongos') return '';
      return host;
   }

   function directShardRoleBook(topology) {
      /*
       *  One book for the walk. Null when this topology does not grant.
       *  ready resolves after every tracked member has finished its attempt,
       *  so a secondary does not read user databases before the role replicates.
       */
      if (!topology || (topology.cluster && topology.cluster.kind) !== 'sharded') return null;
      if (typeof serverVer === 'function' && !serverVer('8.0')) return null;
      const user = currentAuthUser();
      if (!user) return null;
      let remaining = (topology.nodes || []).filter(node => directShardRoleHost(node)).length;
      let resolveReady;
      const ready = new Promise(resolve => { resolveReady = resolve; });
      if (remaining === 0) resolveReady();
      return {
         user,
         "granted": 0,
         "failed": 0,
         "revokeFailed": [],
         ready,
         tracks(node) { return !!directShardRoleHost(node); },
         arrive() {
            remaining -= 1;
            if (remaining <= 0) resolveReady();
         }
      };
   }

   async function directShardRoleOnSession(session, book, helloDoc, node) {
      /*
       *  Grant on this child session. connectionStatus is a driver command.
       *  helloDoc is the probe connectAndGather already stored. A mongos
       *  is not tracked. The attempt waits until every tracked member has
       *  arrived, then the caller gathers.
       */
      const tracked = !!(book && typeof book.tracks === 'function' && book.tracks(node));
      let status = 'skip';
      try {
         if (!tracked) return status;
         if (!session || !session.db || !book.user) {
            status = 'failed';
            return status;
         }
         const admin = session.db.getSiblingDB('admin');
         const cs = await awaitPlain(driverCommand(admin, { "connectionStatus": 1 })) || {};
         const roles = (cs.authInfo && cs.authInfo.authenticatedUserRoles) || [];
         if (hasDirectShardOperationsRole(roles)) {
            status = 'already';
            return status;
         }
         if (!helloDoc || !helloDoc.isWritablePrimary) {
            status = 'not_primary';
            return status;
         }
         const res = await awaitPlain(driverCommand(session.db.getSiblingDB(book.user.db), {
            "grantRolesToUser": book.user.user,
            "roles": [{ "role": 'directShardOperations', "db": 'admin' }],
            "writeConcern": { "w": 'majority', "wtimeout": 10000 }
         }));
         status = (res && res.ok) ? 'granted' : 'failed';
         return status;
      } catch (e) {
         const msg = (e && (e.errmsg || e.message)) || String(e);
         status = /not writable primary|not master|not primary/i.test(msg) ? 'not_primary' : 'failed';
         return status;
      } finally {
         if (tracked && book) {
            if (status === 'granted') book.granted++;
            else if (status === 'failed') book.failed++;
            if (typeof book.arrive === 'function') book.arrive();
            if (book.ready && typeof book.ready.then === 'function') await book.ready;
         }
      }
   }

   async function finishDirectShardRole(session, book, node, status) {
      /*
       *  Revoke on the same session that granted. already and not_primary
       *  leave the user alone. granted was counted before the gather.
       */
      if (!session || !book || !book.user || status !== 'granted') return;
      try {
         const res = await awaitPlain(driverCommand(session.db.getSiblingDB(book.user.db), {
            "revokeRolesFromUser": book.user.user,
            "roles": [{ "role": 'directShardOperations', "db": 'admin' }],
            "writeConcern": { "w": 'majority', "wtimeout": 10000 }
         }));
         if (res && res.ok) return;
      } catch (_) { /* recorded below */ }
      book.revokeFailed.push(node && node.instance);
   }

   function directShardRoleWarnings(book) {
      const warnings = [];
      if (!book) return warnings;
      if (book.granted) {
         warnings.push({
            "code": 'directShardOperationsAssumed',
            "message": 'Temporarily granted the directShardOperations role on shard-local users so MongoDB 8+ allows user-database dbStats on direct shard connections. The role is revoked after the walk.'
         });
      } else if (book.failed) {
         warnings.push({
            "code": 'directShardOperationsRequired',
            "message": 'MongoDB 8+ rejected user-database dbStats on direct shard connections. Grant the built-in directShardOperations role on each shard-local user, or shard-local userAdmin was unable to grant it for this walk.'
         });
      }
      for (const instance of book.revokeFailed || []) {
         warnings.push({
            "code": 'directShardOperationsRevokeFailed',
            "message": `Failed to revoke the directShardOperations role on ${instance} after the walk. Revoke it on that shard-local user.`
         });
      }
      return warnings;
   }

   /*
    *  Contract
    */

   /*
    *  Contract
    */
   function freeStorageKnown(bytes) {
      return bytes != null && !Number.isNaN(+bytes);
   }

   function collectionCompactionExtra(collection = {}) {
      const name = collection.name || '';
      const ns = collection.namespace || '';
      return {
         "oplog": name === 'oplog.rs' || ns === 'local.oplog.rs',
         "incomplete": collection.freeStorageComplete === false
      };
   }

   function indexCompactionExtra(index = {}) {
      return {
         "idIndex": index.name === '_id_',
         "shardKeyIndex": index.shardKeyIndex === true,
         "incomplete": index.freeStorageComplete === false
      };
   }

   function formatCompaction(kind, storageSize, freeStorageSize, { oplog = false, idIndex = false, shardKeyIndex = false, incomplete = false } = {}) {
      if (!freeStorageKnown(freeStorageSize)) return 'N/A ';
      if (kind === 'collection') {
         if (oplog && compactionHelper('collection', storageSize, freeStorageSize)) return 'wait';
         if (compactionHelper('collection', storageSize, freeStorageSize)) return 'compact';
         return incomplete ? 'N/A ' : '———— ';
      }
      if (kind === 'index') {
         // _id_ cannot be dropped. On FCV 6.0+ neither can the last remaining
         // ranged shard-key index. Both are collection compact() at the index threshold.
         if ((idIndex || shardKeyIndex) && compactionHelper('index', storageSize, freeStorageSize)) return 'compact';
         if (compactionHelper('index', storageSize, freeStorageSize)) return 'rebuild';
         return incomplete ? 'N/A ' : '———— ';
      }
      if (kind === 'dbPath') {
         if (compactionHelper('dbPath', storageSize, freeStorageSize)) return 'resync';
         return incomplete ? 'N/A ' : '———— ';
      }
      return incomplete ? 'N/A ' : '———— ';
   }

   function actionKey(label) {
      return String(label || '').trim();
   }

   function isWorkAction(label) {
      const key = actionKey(label);
      return key === 'rebuild' || key === 'compact' || key === 'wait' || key === 'resync';
   }

   function indexAction(index = {}) {
      return formatCompaction('index', index.storageSize, index.freeStorageSize, indexCompactionExtra(index));
   }

   function collectionAction(collection = {}) {
      /*
       *  compact() is the collection operation. It also rebuilds ready indexes,
       *  so an index rebuild, an _id_ compact, or the last shard-key index
       *  compact promotes the collection to compact.
       *  wait on the oplog stays wait.
       */
      const own = formatCompaction('collection', collection.storageSize, collection.freeStorageSize, collectionCompactionExtra(collection));
      if (actionKey(own) === 'wait' || actionKey(own) === 'compact') return own;
      const promoted = (collection.indexes || []).some(index => {
         const label = actionKey(indexAction(index));
         return label === 'rebuild' || label === 'compact';
      });
      return promoted ? 'compact' : own;
   }

   function jsonAction(label) {
      const key = actionKey(label);
      return isWorkAction(key) ? key : null;
   }

   function rankCompactionLabel(label) {
      /*
       *  Higher = stronger recommendation. N/A and unknown sort last.
       *  Rank is for sort only. The printed rollup does not use it.
       */
      const key = actionKey(label);
      if (key === 'resync') return 4;
      if (key === 'rebuild') return 3;
      if (key === 'compact') return 2;
      if (key === 'wait') return 1;
      if (key === '————') return 0;
      return null;
   }

   function compactionSortKey(o = {}, type = 'collection') {
      if (type === 'db') {
         const collections = o.collections || [];
         const unmeasured = !collections.length && countTotal(o.ncollections) > 0;
         if (!unmeasured) {
            const ranks = [];
            collections.forEach(collection => {
               ranks.push(rankCompactionLabel(collectionAction(collection)));
               (collection.indexes || []).forEach(index => ranks.push(rankCompactionLabel(indexAction(index))));
            });
            const known = ranks.filter(rank => rank != null);
            if (!known.length) return null;
            return Math.max.apply(null, known);
         }
         const ns = rankCompactionLabel(formatCompaction('collection', o.storageSize, o.freeStorageSize, {
            "incomplete": o.freeStorageComplete === false
         }));
         const idx = rankCompactionLabel(formatCompaction('index', o.totalIndexSize, o.totalIndexBytesReusable, {
            "incomplete": o.totalIndexBytesReusableComplete === false
         }));
         if (ns == null && idx == null) return null;
         return Math.max(ns == null ? 0 : ns, idx == null ? 0 : idx);
      }
      if (type === 'index') return rankCompactionLabel(indexAction(o));
      return rankCompactionLabel(collectionAction(o));
   }

   function jsonNumber(n) {
      if (n == null || n === '') return null;
      if (typeof n === 'object' && typeof n.toNumber === 'function') n = n.toNumber();
      const v = +n;
      return Number.isFinite(v) ? v : null;
   }

   function jsonCount(n) {
      if (Array.isArray(n)) return n.map(v => jsonNumber(v));
      return jsonNumber(n);
   }

   function jsonFree(n) {
      if (!freeStorageKnown(n)) return null;
      return jsonNumber(n);
   }

   function jsonReuse(freeStorageSize, storageSize) {
      if (!freeStorageKnown(freeStorageSize) || !(+storageSize > 0)) return null;
      const ratio = +freeStorageSize / +storageSize;
      return Number.isFinite(ratio) ? ratio : null;
   }

   function jsonCompression(dataSize, storageSize, freeStorageSize) {
      if (!freeStorageKnown(freeStorageSize) || !(+storageSize > 0)) return null;
      const denom = +storageSize - +freeStorageSize;
      if (!(denom > 0)) return null;
      const ratio = +dataSize / denom;
      return Number.isFinite(ratio) ? ratio : null;
   }

   function jsonCompaction(kind, storageSize, freeStorageSize, extra = {}) {
      const label = formatCompaction(kind, storageSize, freeStorageSize, extra);
      if (!label || label === 'N/A ' || label === '———— ') return null;
      return label;
   }

   function jsonIndex(index = {}) {
      const name = index.name || '';
      const storageSize = jsonNumber(index.storageSize);
      const freeStorageSize = jsonFree(index.freeStorageSize);
      const row = {
         "name": name,
         "kind": 'index',
         "storageSize": storageSize,
         "freeStorageSize": freeStorageSize,
         "reuse": jsonReuse(freeStorageSize, storageSize),
         "freeStorageComplete": index.freeStorageComplete !== false,
         "compaction": jsonAction(indexAction(index))
      };
      if (index.shardKeyIndex === true) row.shardKeyIndex = true;
      return row;
   }

   function jsonCollection(dbName, collection = {}) {
      const unauthorized = isUnauthorizedCollection(collection);
      const unavailable = isUnavailableCollection(collection);
      const name = catalogName(collection) || (collection.name || '');
      const ns = `${dbName}.${name}`;
      const storageSize = jsonNumber(collection.storageSize);
      const freeStorageSize = jsonFree(collection.freeStorageSize);
      const dataSize = jsonNumber(collection.dataSize);
      const totalIndexSize = jsonNumber(collection.totalIndexSize);
      const totalIndexBytesReusable = jsonFree(collection.totalIndexBytesReusable);
      const indexes = (collection.indexes || []).map(jsonIndex);
      return {
         ns, "db": dbName, name,
         "kind": 'collection',
         unauthorized,
         unavailable,
         dataSize, storageSize, freeStorageSize,
         "reuse": jsonReuse(freeStorageSize, storageSize),
         "objects": jsonNumber(collection.objects),
         "orphans": jsonNumber(collection.orphans),
         "compression": jsonCompression(dataSize, storageSize, freeStorageSize),
         "compressor": collection.compressor || null,
         "nindexes": jsonNumber(collection.nindexes) ?? indexes.length,
         totalIndexSize, totalIndexBytesReusable,
         "idxReuse": jsonReuse(totalIndexBytesReusable, totalIndexSize),
         "freeStorageComplete": collection.freeStorageComplete !== false,
         "totalIndexBytesReusableComplete": collection.totalIndexBytesReusableComplete !== false,
         "statsIncomplete": collection.statsIncomplete === true,
         "compaction": jsonAction(collectionAction(collection)),
         indexes
      };
   }

   function jsonDatabase(database = {}) {
      const name = database.name || '';
      const collections = (database.collections || []).map(c => jsonCollection(name, c));
      const views = (database.views || []).map(v => ({
         "name": v.name,
         "ns": `${name}.${v.name}`,
         "kind": 'view'
      }));
      const storageSize = jsonNumber(database.storageSize);
      const freeStorageSize = jsonFree(database.freeStorageSize);
      const dataSize = jsonNumber(database.dataSize);
      const totalIndexSize = jsonNumber(database.totalIndexSize);
      const totalIndexBytesReusable = jsonFree(database.totalIndexBytesReusable);
      const freeIncomplete = database.freeStorageComplete === false;
      const idxIncomplete = database.totalIndexBytesReusableComplete === false;
      return {
         name,
         "unauthorized": database.unauthorized === true,
         "statsError": database.statsError || null,
         dataSize, storageSize, freeStorageSize,
         "reuse": jsonReuse(freeStorageSize, storageSize),
         "objects": jsonNumber(database.objects),
         "ncollections": jsonCount(database.ncollections),
         "nviews": jsonCount(database.nviews),
         "namespaces": jsonCount(database.namespaces),
         "nindexes": jsonCount(database.nindexes),
         totalIndexSize, totalIndexBytesReusable,
         "idxReuse": jsonReuse(totalIndexBytesReusable, totalIndexSize),
         "compression": jsonCompression(dataSize, storageSize, freeStorageSize),
         "freeStorageSizeSource": database.freeStorageSizeSource || 'unknown',
         "freeStorageComplete": database.freeStorageComplete === true,
         "totalIndexBytesReusableSource": database.totalIndexBytesReusableSource || 'unknown',
         "totalIndexBytesReusableComplete": database.totalIndexBytesReusableComplete === true,
         "catalogCoverageComplete": database.catalogCoverageComplete !== false,
         "compaction": null,
         "idxCompaction": null,
         collections,
         views
      };
   }

   function isMongosNode(node = {}) {
      return node.proc === 'mongos' || node.role === 'mongos';
   }

   function mongodStatsNodes(topology) {
      return ((topology && topology.nodes) || []).filter(
         node => node && node.stats && !isMongosNode(node)
      );
   }

   function filesystemVolumeKey(node = {}) {
      /*
       *  Unique volume: host + db.stats() fsTotalSize. Dedicated storage per
       *  host stays one key each. Co-located members on one disk collapse.
       *  Strip :port — hostname may be hostInfo (bare) or serverStatus.host /
       *  hello.me (host:port). Omit used bytes — sequential gathers drift.
       */
      const stats = node.stats || {};
      const used = jsonNumber(stats.fsUsedSize);
      const total = jsonNumber(stats.fsTotalSize);
      if (used == null || total == null || !(total > 0)) return null;
      const host = String(
         hostNameFromHostPort(node.hostname)
         || hostNameFromHostPort(node.instance)
         || ''
      ).trim().toLowerCase();
      if (!host || host === 'unknown') return `instance:${node.instance}\0${total}`;
      return `${host}\0${total}`;
   }

   function replicaGroupKey(node = {}, topology = {}) {
      /*
       *  One key per replica set. A shard id (or config) groups that set.
       *  A plain replica set has no shard id; every member shares setName.
       */
      const shards = Array.isArray(node.shards)
         ? node.shards.filter(id => id != null && String(id) !== '')
         : [];
      if (shards.length === 1) return `shard:${shards[0]}`;
      if (node.configsvr) return 'shard:config';
      const setName = topology.cluster && topology.cluster.setName;
      return setName ? `set:${setName}` : 'set:replSet';
   }

   function roundedMean(values) {
      const nums = values.filter(n => Number.isFinite(n));
      if (!nums.length) return 0;
      const sum = nums.reduce((a, b) => a + b, 0);
      return Math.round(sum / nums.length);
   }

   function clusterObjectCount(nodes, topology) {
      /*
       *  Members of one replica set hold the same documents. Average those
       *  counts and round. A sharded cluster sums the shard averages. CSRS
       *  is its own set, added once.
       */
      const groups = new Map();
      nodes.forEach(node => {
         const key = replicaGroupKey(node, topology);
         if (!groups.has(key)) groups.set(key, []);
         const n = Number(node.stats && node.stats.objects);
         if (Number.isFinite(n)) groups.get(key).push(n);
      });
      let total = 0;
      groups.forEach(counts => { total += roundedMean(counts); });
      return total;
   }

   function clusterConsumptionStats(topology) {
      /*
       *  Sum mongod dbPaths (shard replica copies, CSRS members). Skip mongos
       *  so the router cluster-data aggregate is not added on top.
       *  Filesystem used/capacity is unique host+fsTotalSize (shared disk
       *  counted once). Size on disk still sums every dbPath.
       *  Object count averages each replica set, then sums the sets.
       */
      const nodes = mongodStatsNodes(topology);
      if (nodes.length < 2) return null;
      const acc = {
         "dataSize": 0,
         "storageSize": 0,
         "objects": 0,
         "ncollections": 0,
         "nviews": 0,
         "namespaces": 0,
         "nindexes": 0,
         "totalIndexSize": 0,
         "freeStorageSize": 0,
         "totalIndexBytesReusable": 0,
         "fsUsedSize": 0,
         "fsTotalSize": 0,
         "fsVolumeCount": 0,
         "freeStorageComplete": true,
         "totalIndexBytesReusableComplete": true,
         "catalogCoverageComplete": true
      };
      let freeKnown = true, idxFreeKnown = true, fsKnown = true;
      const seenVol = new Set();
      nodes.forEach(node => {
         const stats = node.stats;
         acc.dataSize += +stats.dataSize || 0;
         acc.storageSize += +stats.storageSize || 0;
         acc.ncollections += countTotal(stats.ncollections);
         acc.nviews += countTotal(stats.nviews);
         acc.namespaces += countTotal(stats.namespaces);
         acc.nindexes += countTotal(stats.nindexes);
         acc.totalIndexSize += +stats.totalIndexSize || 0;
         if (!freeStorageKnown(stats.freeStorageSize)) freeKnown = false;
         else acc.freeStorageSize += +stats.freeStorageSize;
         if (!freeStorageKnown(stats.totalIndexBytesReusable)) idxFreeKnown = false;
         else acc.totalIndexBytesReusable += +stats.totalIndexBytesReusable;
         if (stats.freeStorageComplete === false) acc.freeStorageComplete = false;
         if (stats.totalIndexBytesReusableComplete === false) {
            acc.totalIndexBytesReusableComplete = false;
         }
         if (stats.catalogCoverageComplete === false) acc.catalogCoverageComplete = false;
         const key = filesystemVolumeKey(node);
         if (key == null) fsKnown = false;
         else if (!seenVol.has(key)) {
            seenVol.add(key);
            acc.fsUsedSize += jsonNumber(stats.fsUsedSize);
            acc.fsTotalSize += jsonNumber(stats.fsTotalSize);
         }
      });
      acc.objects = clusterObjectCount(nodes, topology);
      acc.fsVolumeCount = seenVol.size;
      if (!freeKnown) {
         acc.freeStorageSize = null;
         acc.freeStorageComplete = false;
      }
      if (!idxFreeKnown) {
         acc.totalIndexBytesReusable = null;
         acc.totalIndexBytesReusableComplete = false;
      }
      if (!fsKnown) {
         acc.fsUsedSize = null;
         acc.fsTotalSize = null;
         acc.fsVolumeCount = 0;
      }
      acc.freeStorageSizeSource = freeKnown ? 'dbStats' : 'unknown';
      acc.totalIndexBytesReusableSource = idxFreeKnown ? 'dbStats' : 'unknown';
      return acc;
   }

   function jsonTopology(topology) {
      if (!topology || typeof topology !== 'object') return null;
      const cluster = topology.cluster || {};
      const kind = cluster.kind || null;
      const expanded = topologyDepthExpanded();
      const consumption = clusterConsumptionStats(topology);
      const out = {
         "kind": kind,
         "setName": cluster.setName || null,
         "shardIds": Array.isArray(cluster.shardIds) ? cluster.shardIds : [],
         "configSetName": cluster.configSetName || null,
         "nodes": (topology.nodes || []).map(node => {
            const row = {
               "instance": node.instance || null,
               "hostname": node.hostname || null,
               "proc": node.proc || null,
               "role": node.role || null,
               "connecting": node.connecting === true,
               "shards": Array.isArray(node.shards) ? node.shards : [],
               "configsvr": node.configsvr === true,
               "dbPath": node.dbPath || null,
               "stats": node.stats ? jsonTotals(node.stats) : null,
               "error": node.error || null
            };
            if (expanded && node.stats && !node.connecting) {
               row.databases = (node.stats.databases || []).map(jsonDatabase);
            }
            return row;
         }),
         "errors": Array.isArray(topology.errors) ? topology.errors : []
      };
      if (consumption) {
         /*
          *  Cluster bytes are a sum across dbPaths. That sum is not a resync
          *  target. Per-member stats.compaction still carries that dbPath.
          */
         const totals = jsonTotals(consumption);
         totals.compaction = null;
         totals.idxCompaction = null;
         out.consumption = totals;
      }
      return out;
   }

   function jsonTotals(dbStats = {}) {
      const storageSize = jsonNumber(dbStats.storageSize);
      const freeStorageSize = jsonFree(dbStats.freeStorageSize);
      const dataSize = jsonNumber(dbStats.dataSize);
      const totalIndexSize = jsonNumber(dbStats.totalIndexSize);
      const totalIndexBytesReusable = jsonFree(dbStats.totalIndexBytesReusable);
      const freeIncomplete = dbStats.freeStorageComplete === false;
      const idxIncomplete = dbStats.totalIndexBytesReusableComplete === false;
      const totalSize = (storageSize != null || totalIndexSize != null)
         ? (storageSize || 0) + (totalIndexSize || 0)
         : null;
      const totalFreeStorageSize = (freeStorageKnown(freeStorageSize)
         && freeStorageKnown(totalIndexBytesReusable))
         ? jsonNumber(+freeStorageSize + +totalIndexBytesReusable)
         : null;
      const fsUsedSize = jsonNumber(dbStats.fsUsedSize);
      const fsTotalSize = jsonNumber(dbStats.fsTotalSize);
      const fsFreeSize = (fsUsedSize != null && fsTotalSize != null)
         ? jsonNumber(fsTotalSize - fsUsedSize)
         : null;
      const out = {
         dataSize, storageSize, freeStorageSize,
         "reuse": jsonReuse(freeStorageSize, storageSize),
         "objects": jsonNumber(dbStats.objects),
         "ncollections": jsonCount(dbStats.ncollections),
         "nviews": jsonCount(dbStats.nviews),
         "namespaces": jsonCount(dbStats.namespaces),
         "nindexes": jsonCount(dbStats.nindexes),
         totalIndexSize, totalIndexBytesReusable,
         "idxReuse": jsonReuse(totalIndexBytesReusable, totalIndexSize),
         totalSize, totalFreeStorageSize,
         "totalReuse": jsonReuse(totalFreeStorageSize, totalSize),
         fsUsedSize, fsTotalSize, fsFreeSize,
         "compression": jsonCompression(dataSize, storageSize, freeStorageSize),
         "freeStorageSizeSource": dbStats.freeStorageSizeSource || 'unknown',
         "freeStorageComplete": dbStats.freeStorageComplete === true,
         "totalIndexBytesReusableSource": dbStats.totalIndexBytesReusableSource || 'unknown',
         "totalIndexBytesReusableComplete": dbStats.totalIndexBytesReusableComplete === true,
         "catalogCoverageComplete": dbStats.catalogCoverageComplete !== false,
         "compaction": jsonCompaction('dbPath', storageSize, freeStorageSize, { "incomplete": freeIncomplete }),
         "idxCompaction": null
      };
      if (dbStats.fsVolumeCount != null && Number.isFinite(+dbStats.fsVolumeCount)) {
         out.fsVolumeCount = Math.floor(+dbStats.fsVolumeCount);
      }
      return out;
   }

   function jsonWarnings(dbStats = {}) {
      const warnings = [];
      if (typeof __dbstatsAuthRequired !== 'undefined' && __dbstatsAuthRequired) {
         warnings.push({
            "code": 'authRequired',
            "message": 'MongoServerError: Unauthorized user requires authentication.'
         });
      }
      if (typeof __mdblibShellIncompatible !== 'undefined' && __mdblibShellIncompatible) {
         warnings.push({
            "code": 'incompatibleShell',
            "message": `Possible incompatible non-GA shell version detected: ${__mdblibShellIncompatible}`
         });
      }
      if (typeof __mdblibServerUnsupported !== 'undefined' && __mdblibServerUnsupported) {
         warnings.push({
            "code": 'unsupportedServer',
            "message": `Unsupported mongod/s version detected: ${__mdblibServerUnsupported}`
         });
      }
      if (typeof __dbstatsResolved !== 'undefined' && Array.isArray(__dbstatsResolved.warnings)) {
         warnings.push(...__dbstatsResolved.warnings);
      }
      if (Array.isArray(dbStats.gatherWarnings) && dbStats.gatherWarnings.length) {
         warnings.push(...dbStats.gatherWarnings);
      }
      if (typeof __dbstatsAuthzInadequate !== 'undefined' && __dbstatsAuthzInadequate) {
         warnings.push({
            "code": 'authzInadequate',
            "message": "The connecting user's authz privileges may be inadequate to report all namespace statistics. Inherit clusterMonitor@admin and readAnyDatabase@admin at a minimum."
         });
      }
      const hide = hidesDbStatsFreeStorage();
      const rolled = dbStats.freeStorageSizeSource === 'collStatsRollup'
         || dbStats.totalIndexBytesReusableSource === 'collStatsRollup';
      const incomplete = dbStats.freeStorageComplete === false
         || dbStats.totalIndexBytesReusableComplete === false;
      const unknown = !freeStorageKnown(dbStats.freeStorageSize)
         || !freeStorageKnown(dbStats.totalIndexBytesReusable);
      const listingIncomplete = dbStats.catalogCoverageComplete === false
         || (dbStats.databases || []).some(d => d.catalogCoverageComplete === false);
      if (hide && rolled && incomplete) {
         warnings.push({
            "code": 'freeStorageIncomplete',
            "message": 'Free blocks rolled up from collection WiredTiger stats; db.stats() omits reusable bytes on this tier. Totals may exclude unauthorized or filtered namespaces and are a lower bound.'
         });
      } else if (hide && rolled) {
         warnings.push({
            "code": 'freeStorageCollStatsRollup',
            "message": 'Free blocks rolled up from collection WiredTiger stats; db.stats() omits reusable bytes on this tier.'
         });
      } else if (hide && unknown) {
         warnings.push({
            "code": 'freeStorageUnavailable',
            "message": 'Free blocks / reuse unavailable (WiredTiger free-space stats hidden on this tier).'
         });
      } else if (incomplete) {
         warnings.push({
            "code": 'filteredNamespaceRollup',
            "message": 'Database and dbPath totals are a rollup of listed collections; they exclude filtered or unauthorized namespaces and are a lower bound.'
         });
      } else if (listingIncomplete) {
         warnings.push({
            "code": 'catalogIncomplete',
            "message": 'Listed collections may omit filtered or unauthorized namespaces; database and dbPath totals are db.stats().'
         });
      }
      if (dbStats.catalogFallback === true) {
         let message = 'Catalog listing used listCollections after $listCatalog/$listClusterCatalog was unavailable or unauthorized.';
         if (dbStats.catalogFallbackError) message += ` ${dbStats.catalogFallbackError}`;
         warnings.push({
            "code": 'catalogFallback',
            "message": message
         });
      }
      return warnings;
   }

   function mongodVersionLabel() {
      if (typeof serverVerString === 'function') {
         const s = serverVerString();
         if (s) return s;
      }
      return '';
   }

   function toJsonContract(dbStats = {}) {
      /*
       *  Versioned snapshot: bytes as numbers, unknown free-space as null.
       *  Hierarchical rollup plus a flat namespaces list. No printer fields.
       */
      const databases = (dbStats.databases || []).map(jsonDatabase);
      const payload = {
         "ok": 1,
         "name": 'dbstats.js',
         "version": '2.0.5',
         "generatedAt": new Date(),
         "hostname": dbStats.hostname || null,
         "proc": dbStats.proc || null,
         "instance": dbStats.instance || null,
         "mongod": mongodVersionLabel(),
         "dbPath": dbStats.dbPath || null,
         "shards": Array.isArray(dbStats.shards) ? dbStats.shards : [],
         "topology": jsonTopology(dbStats.topology),
         "catalog": {
            "builder": dbStats.catalogBuilder || 'legacy',
            "fallback": dbStats.catalogFallback === true
         },
         "totals": jsonTotals(dbStats),
         databases,
         "namespaces": databases.flatMap(d => d.collections),
         "warnings": jsonWarnings(dbStats)
      };
      if (dbStats.profile) payload.profile = dbStats.profile;
      return payload;
   }

   function jsonStringifyReplacer(_key, value) {
      if (value instanceof Date) return value.toISOString();
      if (value != null && typeof value === 'object' && typeof value.toNumber === 'function') return value.toNumber();
      return value;
   }

   function jsonOut(dbStats = {}) {
      /*
       *  CLI JSON: strict JSON.stringify of the versioned contract (jq-safe).
       *  Return value is the same object for load() / module callers.
       */
      const payload = toJsonContract(dbStats);
      console.log(JSON.stringify(payload, jsonStringifyReplacer, 2));
      return payload;
   }

   function jsonForScript(value) {
      return JSON.stringify(value, jsonStringifyReplacer)
         .replace(/</g, '\\u003c')
         .replace(/\u2028/g, '\\u2028')
         .replace(/\u2029/g, '\\u2029');
   }

   /*
    *  Terminal printer
    */

   /*
    *  Terminal printer
    */
   function outputVerbosity() {
      const v = String(outputOptions.verbosity || 'full').toLowerCase();
      if (v === 'summary' || v === 'summaryidx' || v === 'compactonly') return v;
      return 'full';
   }

   function leafCompactionColumns() {
      /*
       *  Compaction on collection/index/namespace rows (matches HTML).
       *  compactOnly still filters which rows print.
       */
      return true;
   }

   function dbTableCompactionColumns() {
      /*
       *  Database-header tables keep Compaction aligned with leaf rows.
       *  dbPath totals always print it via columnHeaders() default.
       */
      return true;
   }

   function limitN() {
      const n = Math.floor(+limitOptions.n);
      return (Number.isFinite(n) && n > 0) ? n : 0;
   }

   function limitFloor(key) {
      const v = +limitOptions[key];
      return (Number.isFinite(v) && v > 0) ? v : 0;
   }

   function limitActive() {
      if (limitN() > 0) return true;
      return ['dataSize', 'storageSize', 'freeStorageSize', 'reuse', 'compression', 'objects']
         .some(key => limitFloor(key) > 0);
   }

   function reclaimableBytes(o = {}, kind = 'collection') {
      if (kind === 'db') {
         const a = freeStorageKnown(o.freeStorageSize) ? +o.freeStorageSize : null;
         const b = freeStorageKnown(o.totalIndexBytesReusable) ? +o.totalIndexBytesReusable : null;
         if (a == null && b == null) return null;
         return (a || 0) + (b || 0);
      }
      return freeStorageKnown(o.freeStorageSize) ? +o.freeStorageSize : null;
   }

   function rowMeetsLimit(o = {}, kind = 'collection') {
      const dataSize = limitFloor('dataSize');
      const storageSize = limitFloor('storageSize');
      const freeStorageSize = limitFloor('freeStorageSize');
      let reuse = limitFloor('reuse');
      const compression = limitFloor('compression');
      const objects = limitFloor('objects');
      if (kind === 'index') {
         if (storageSize && !(+o.storageSize >= storageSize)) return false;
         if (freeStorageSize) {
            if (!freeStorageKnown(o.freeStorageSize) || !(+o.freeStorageSize >= freeStorageSize)) return false;
         }
         if (reuse) {
            if (reuse > 1) reuse = reuse / 100;
            const r = jsonReuse(o.freeStorageSize, o.storageSize);
            if (r == null || !(r >= reuse)) return false;
         }
         return true;
      }
      if (dataSize && !(+o.dataSize >= dataSize)) return false;
      if (storageSize && !(+o.storageSize >= storageSize)) return false;
      if (freeStorageSize) {
         const free = reclaimableBytes(o, kind);
         if (free == null || !(free >= freeStorageSize)) return false;
      }
      if (reuse) {
         if (reuse > 1) reuse = reuse / 100;
         const r = jsonReuse(o.freeStorageSize, o.storageSize);
         if (r == null || !(r >= reuse)) return false;
      }
      if (compression) {
         const c = +o.compression;
         if (!Number.isFinite(c) || !(c >= compression)) return false;
      }
      if (objects && !(+o.objects >= objects)) return false;
      return true;
   }

   function printerSortSpec(type) {
      const o = sortOptions[type] || {};
      const key = Object.keys(o).find(k => o[k] !== 0);
      if (key) return { "key": key, "dir": o[key] === -1 ? -1 : 1 };
      if (type === 'namespace') return printerSortSpec('collection');
      return null;
   }

   function printerHasSort(type) {
      const o = sortOptions[type] || {};
      return Object.keys(o).some(key => o[key] !== 0);
   }

   function printerRank(type) {
      if (type === 'namespace' && printerHasSort('namespace')) return sortBy('namespace');
      if (type === 'namespace' && printerHasSort('collection')) return sortBy('collection');
      if (printerHasSort(type)) return sortBy(type);
      const compactType = (type === 'namespace') ? 'collection' : type;
      const freeCmp = compareBy(o => reclaimableBytes(o, compactType), -1);
      const compactCmp = compareBy(o => compactionSortKey(o, compactType), -1);
      return (a, b) => {
         const byFree = freeCmp(a, b);
         return byFree ? byFree : compactCmp(a, b);
      };
   }

   function indexIsCompactable(index = {}) {
      return jsonCompaction('index', index.storageSize, index.freeStorageSize, indexCompactionExtra(index)) != null;
   }

   function collectionHasCompactable(collection = {}) {
      /*
       *  compactOnly keeps a collection when its own action is compact or
       *  wait, or an index rebuild, _id_ compact, or last shard-key index
       *  compact promotes it to compact.
       */
      return jsonAction(collectionAction(collection)) != null;
   }

   function projectIndexes(collection = {}) {
      const verb = outputVerbosity();
      let indexes = collection.indexes || [];
      if (verb === 'compactonly') indexes = indexes.filter(indexIsCompactable);
      return indexes.filter(index => rowMeetsLimit(index, 'index'));
   }

   function projectDatabases(databases = []) {
      let dbs = databases.filter(database => rowMeetsLimit(database, 'db'));
      if (limitN() > 0) dbs = stableSort(dbs, printerRank('db')).slice(0, limitN());
      return dbs;
   }

   function projectCollectionsByDatabase(dbStats = {}) {
      const verb = outputVerbosity();
      const rows = [];
      (dbStats.databases || []).forEach(database => {
         let collections = database.collections || [];
         if (verb === 'compactonly') collections = collections.filter(collectionHasCompactable);
         collections.forEach(collection => rows.push({ database, collection }));
      });
      const filtered = rows.filter(row => rowMeetsLimit(row.collection, 'collection'));
      const ranked = (limitN() > 0)
         ? stableSort(filtered, (a, b) => printerRank('collection')(a.collection, b.collection)).slice(0, limitN())
         : filtered;
      const grouped = [];
      const seen = new Map();
      ranked.forEach(({ database, collection }) => {
         let group = seen.get(database);
         if (!group) {
            group = { database, "collections": [] };
            seen.set(database, group);
            grouped.push(group);
         }
         group.collections.push(collection);
      });
      return grouped;
   }

   function formatUnit(metric) {
      /*
       *  Pretty format unit
       */
      return scaled.format(metric);
   }

   function formatGroupedCount(n) {
      /*
       *  Object counts group by thousands. JSON keeps the number.
       */
      if (n == null || n === '') return '';
      if (typeof n === 'object' && typeof n.toNumber === 'function') n = n.toNumber();
      const value = Number(n);
      if (!Number.isFinite(value)) return String(n);
      return value.toLocaleString('en-US');
   }

   function formatStorageSize(bytes, { stub = false, allocUnit } = {}) {
      /*
       *  On-disk size. Stubs stay 0. Measured empty WT tables display the allocation
       *  unit (default 4 KiB). JSON keeps the measured number.
       */
      if (stub) return formatUnit(bytes == null ? 0 : bytes);
      if (bytes == null || Number.isNaN(+bytes)) return formatUnit(0);
      if (+bytes === 0) {
         const unit = +allocUnit;
         const floor = (Number.isFinite(unit) && unit > 0) ? unit : WIREDTIGER_MIN_ALLOC_SIZE;
         return formatUnit(floor);
      }
      return formatUnit(bytes);
   }

   function formatPct(numerator = 0, denominator = 1) {
      /*
       *  One decimal. Integer part is two digits with a space, not a
       *  leading zero: 5.0% → " 5.0%", 50.0% → "50.0%".
       *  Zero/null/NaN denominator → N/A (not Infinity%/NaN%).
       */
      const num = +numerator, den = +denominator;
      if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return 'N/A';
      const pct = (num / den) * 100;
      if (!Number.isFinite(pct)) return 'N/A';
      const sign = pct < 0 ? '-' : '';
      const [ints, frac] = Math.abs(pct).toFixed(1).split('.');
      return `${sign}${ints.padStart(2, ' ')}.${frac}%`;
   }

   function formatFree(bytes, storageSize, { lowerBound = false } = {}) {
      /*
       *  Free / reuse. Hidden WT free-space (Atlas M0/Flex) → N/A, not 0.
       *  lowerBound: collStats rollup may omit unauthorized/filtered NS (*).
       */
      if (!freeStorageKnown(bytes)) {
         return ('N/A / N/A').padStart(freeWidth);
      }
      const unit = formatUnit(bytes) + (lowerBound ? '*' : '');
      return (unit + ' / ' + formatPct(bytes, storageSize)).padStart(freeWidth);
   }

   function compactionLegendItems() {
      /*
       *  Legend copy for tabular and HTML. Matches formatCompaction.
       *  Printed once, before the first table.
       */
      return [
         {
            "key": "compact",
            "text": "Collection or _id_ index: 20% (50% for _id_, or on 6.0+ the last shard-key index) and the 1 MiB floor on 8.0+. compact() includes every ready index."
         },
         {
            "key": "rebuild",
            "text": "Secondary index: drop and rebuild above 50% and the same floor."
         },
         {
            "key": "wait",
            "text": "local.oplog.rs meets the collection threshold. Leave it; wait for capped reuse."
         },
         {
            "key": "resync",
            "text": "dbPath collection storage is above 50% reusable. Initial sync is the reclaim."
         },
         {
            "key": "————",
            "text": "Below those thresholds, or not compactable. N/A means free space is unknown."
         }
      ];
   }

   function compactionColour(label) {
      const key = String(label || '').trim();
      const kinds = key.split(/\s+/).filter(part => part === 'rebuild' || part === 'compact' || part === 'wait' || part === 'resync');
      const colourOf = (name) => {
         if (name === 'compact') return 'green';
         if (name === 'rebuild') return 'yellow';
         if (name === 'wait') return 'bright black';
         if (name === 'resync') return 'red';
         return '';
      };
      if (kinds.length === 1) return colourOf(kinds[0]);
      if (kinds.length > 1) return 'white';
      if (key === 'compact') return 'green';
      if (key === 'rebuild') return 'yellow';
      if (key === 'wait') return 'bright black';
      if (key === 'resync') return 'red';
      if (key === 'N/A' || key === '————') return 'white';
      return 'yellow';
   }

   function wrapLegendText(text, width) {
      const words = String(text).split(/\s+/).filter(Boolean);
      const lines = [];
      let line = '';
      words.forEach(word => {
         const next = line ? `${line} ${word}` : word;
         if (line && visibleWidth(next) > width) {
            lines.push(line);
            line = word;
         } else {
            line = next;
         }
      });
      if (line) lines.push(line);
      return lines.length ? lines : [''];
   }

   function printFoot(level, text) {
      const warn = level === 'WARN';
      const tag = warn ? '[WARN] ' : '[NOTE] ';
      const open = warn ? '[red][WARN] ' : '[yellow][NOTE] ';
      const hang = ' '.repeat(tag.length);
      const colour = warn ? '[red]' : '[yellow]';
      const width = Math.max(16, termWidth - tag.length);
      wrapLegendText(text, width).forEach((line, i) => {
         const lead = i === 0 ? open : `${colour}${hang}`;
         console.log(`${lead}${line}[/]`);
      });
   }

   function printCompactionLegend() {
      const textWidth = Math.max(24, termWidth - 12);
      console.log('');
      printRule('light');
      console.log('[bold][green]Compaction helper recommendations[/]');
      compactionLegendItems().forEach(({ key, text }) => {
         const colour = compactionColour(key);
         wrapLegendText(text, textWidth).forEach((line, i) => {
            const label = i === 0 ? padVisible(key, 8) : padVisible('', 8);
            console.log(`  [${colour}]${label}[/]  ${line}`);
         });
      });
      printRule('light');
   }

   function formatRatio(metric) {
      /*
       *  Pretty format compression ratio. Non-finite (÷0 from StorageMetrics.compression) → N/A.
       *  Below 10, two decimals (2.51:1). Two digits, one decimal (25.1:1).
       *  Three digits and above, no decimal (251:1). Trailing zeros are dropped.
       */
      const value = +metric;
      if (!Number.isFinite(value)) return 'N/A ';
      const abs = Math.abs(value);
      let places = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
      const rounded = Number(abs.toFixed(places));
      if (places > 0 && rounded >= 100) places = 0;
      else if (places > 1 && rounded >= 10) places = 1;
      return `${Number.parseFloat(value.toFixed(places))}:1`;
   }

   function printRule(style = 'light', width = termWidth) {
      const ch = (style === 'heavy') ? '═' : '━';
      console.log(`[bright black]${ch.repeat(width)}[/]`);
   }

   function columnHeaders({ compaction = true } = {}) {
      const head = `${'Data size'.padStart(dataWidth)} ${'Compression'.padStart(compressionWidth)} ${'Size on disk'.padStart(sizeWidth)} ${'Free / reuse'.padStart(freeWidth)} ${'Object count'.padStart(objectWidth)}`;
      return compaction ? `${head}${'Action'.padStart(actionWidth + 1)}` : head;
   }

   function formatShardCounts(shards, counts) {
      /*
       *  Inline per-shard count map for rollup rows
       */
      return JSON.stringify(
         shards.map((shard, i) => ({ [shard]: counts[i] })),
         null, 3
      ).replace(/(?:\n\s+)|(?:\n)/g, ' ');
   }

   function stripMarkupTags(str) {
      return String(str == null ? '' : str).replace(/\[[a-zA-Z][a-zA-Z0-9 ]*\]|\[\/\]/g, '');
   }

   function codePointWidth(cp) {
      if (!cp) return 0;
      if (cp <= 0x1F || (cp >= 0x7F && cp <= 0x9F)) return 0;
      if (cp === 0x200B || cp === 0x200C || cp === 0x200D || cp === 0xFEFF) return 0;
      if (cp >= 0x300 && cp <= 0x36F) return 0;
      if (cp >= 0xFE00 && cp <= 0xFE0F) return 0;
      if (cp >= 0xE0100 && cp <= 0xE01EF) return 0;
      if (cp >= 0x1100 && cp <= 0x115F) return 2;
      if (cp >= 0x2329 && cp <= 0x232A) return 2;
      if (cp >= 0x2E80 && cp <= 0xA4CF && cp !== 0x303F) return 2;
      if (cp >= 0xAC00 && cp <= 0xD7A3) return 2;
      if (cp >= 0xF900 && cp <= 0xFAFF) return 2;
      if (cp >= 0xFE10 && cp <= 0xFE19) return 2;
      if (cp >= 0xFE30 && cp <= 0xFE6F) return 2;
      if (cp >= 0xFF00 && cp <= 0xFF60) return 2;
      if (cp >= 0xFFE0 && cp <= 0xFFE6) return 2;
      if (cp >= 0x1F000 && cp <= 0x1FFFF) return 2;
      if (cp >= 0x2300 && cp <= 0x23FF) return 2;
      if (cp >= 0x2600 && cp <= 0x27BF) return 2;
      if (cp >= 0x2B00 && cp <= 0x2BFF) return 2;
      return 1;
   }

   function visibleWidth(str) {
      let w = 0;
      for (const ch of stripMarkupTags(str)) w += codePointWidth(ch.codePointAt(0));
      return w;
   }

   function padVisible(str, width, fill = ' ') {
      str = String(str == null ? '' : str);
      const w = visibleWidth(str);
      if (w >= width) return str;
      return str + String(fill).repeat(width - w);
   }

   function truncateLabel(label, maxLen, cutWidth) {
      label = (label == null) ? '' : String(label);
      if (visibleWidth(label) <= maxLen) return label;
      const cut = (cutWidth != null) ? cutWidth : Math.max(0, maxLen - 1);
      let out = '';
      let w = 0;
      for (const ch of label) {
         const cw = codePointWidth(ch.codePointAt(0));
         if (w + cw > cut) break;
         out += ch;
         w += cw;
      }
      return `${out}~`;
   }

   function formatCompressionCell(compression, compressor, dataSize) {
      /*
       *  A measured 0 ratio on an empty collection is the allocation unit,
       *  not a compression result. The codec is the cell.
       */
      const abbr = (compressor == null || compressor === '')
         ? ''
         : ((compressor == 'snappy') ? 'snpy' : compressor);
      const noPayload = dataSize != null && !(+dataSize > 0)
         && Number.isFinite(+compression) && +compression === 0;
      if (noPayload && abbr)
         return abbr.padStart(compressionWidth);
      if (!abbr)
         return formatRatio(compression).padStart(compressionWidth);
      return (formatRatio(compression) + abbr.padStart(abbr.length + 1)).padStart(compressionWidth);
   }

   function metricsCols({
      dataSize = 0, compression = 0, compressor, storageSize = 0, freeStorageSize = 0,
      objects, compaction = '———— ', mode = 'full', lowerBound = false,
      stub = false, allocUnit, showCompaction = true
   } = {}) {
      /*
       *  Shared metric columns: full NS row | index rollup | index detail row
       *  Leaf storage (collection/index file) may display the WT min alloc; rollups do not.
       *  Compaction is a rollup column; collection/index/namespace rows omit it
       *  unless compactOnly.
       */
      const actionText = String(compaction || '');
      const compactBit = !showCompaction
         ? ''
         : (actionText.trim()
            ? ` [${compactionColour(actionText)}]${actionText.padStart(actionWidth)}[/]`
            : ''.padStart(actionWidth + 1));
      if (stub && mode !== 'indexRollup' && mode !== 'totalRow') {
         /*
          *  Unauthorized / unavailable is not a measured empty collection.
          *  0 B and 0 objects would read as an empty WiredTiger file.
          */
         const naData = 'N/A'.padStart(dataWidth);
         const naSize = 'N/A'.padStart(sizeWidth);
         const naObj = 'N/A'.padStart(objectWidth);
         const naRatio = 'N/A'.padStart(compressionWidth);
         if (mode === 'indexRow')
            return `${naData} ${formatFree(null)} ${''.padStart(objectWidth)}${compactBit}`;
         return `${naData} ${naRatio} ${naSize} ${formatFree(null)} ${naObj}${compactBit}`;
      }
      if (mode === 'indexRow') {
         return `${''.padStart(dataWidth)} ${''.padStart(compressionWidth)} ${formatStorageSize(storageSize, { stub, allocUnit }).padStart(sizeWidth)} ${formatFree(freeStorageSize, storageSize, { lowerBound })} ${''.padStart(objectWidth)}${compactBit}`;
      }
      if (mode === 'indexRollup') {
         return `${''.padStart(dataWidth)} ${''.padStart(compressionWidth)} ${formatUnit(storageSize).padStart(sizeWidth)} ${formatFree(freeStorageSize, storageSize, { lowerBound })} ${''.padStart(objectWidth)}${compactBit}`;
      }
      if (mode === 'totalRow') {
         const obj = formatGroupedCount(objects).padStart(objectWidth);
         return `${''.padStart(dataWidth)} ${''.padStart(compressionWidth)} ${formatUnit(storageSize).padStart(sizeWidth)} ${formatFree(freeStorageSize, storageSize, { lowerBound })} ${obj}${compactBit}`;
      }
      const obj = formatGroupedCount(objects).padStart(objectWidth);
      return `${formatUnit(dataSize).padStart(dataWidth)} ${formatCompressionCell(compression, compressor, dataSize)} ${formatStorageSize(storageSize, { stub, allocUnit }).padStart(sizeWidth)} ${formatFree(freeStorageSize, storageSize, { lowerBound })} ${obj}${compactBit}`;
   }

   function tallyActions(labels) {
      const order = ['rebuild', 'compact', 'wait', 'resync'];
      const counts = new Map();
      (labels || []).forEach(label => {
         const key = actionKey(label);
         if (!order.includes(key)) return;
         counts.set(key, (counts.get(key) || 0) + 1);
      });
      return order.filter(key => counts.has(key)).map(key => `${key} ×${counts.get(key)}`).join(' ');
   }

   function rollupAdvice(labels, { own = '', summarize = false } = {}) {
      /*
       *  An action on a rollup is only that row's own operation (dbPath resync).
       *  Narrower work stays on the child rows. Summary, which hides those rows,
       *  lists the targeted counts. Blank when the children are on the page.
       *  ———— when every child is below its threshold.
       */
      if (isWorkAction(own)) return actionKey(own);
      const works = (labels || []).map(actionKey).filter(isWorkAction);
      if (!works.length) {
         const keys = (labels || []).map(actionKey).filter(Boolean);
         const ownKey = actionKey(own);
         if (ownKey === 'N/A' && keys.every(key => key === 'N/A')) return 'N/A ';
         if (keys.length && keys.every(key => key === 'N/A')) return 'N/A ';
         return '———— ';
      }
      return summarize ? tallyActions(works) : '';
   }

   function summedQuiet(label) {
      /*
       *  topology.depth summary has db.stats() and no collection rows.
       *  A summed compact or rebuild would widen the job. Leave the cell
       *  blank. Quiet and unknown stay ———— or N/A.
       */
      return isWorkAction(label) ? '' : label;
   }

   function databaseAdvice(database = {}, summarize = false) {
      const collections = database.collections || [];
      const unmeasured = !collections.length && countTotal(database.ncollections) > 0;
      if (unmeasured) {
         return {
            "nsAction": summedQuiet(formatCompaction('collection', database.storageSize, database.freeStorageSize, {
               "incomplete": database.freeStorageComplete === false
            })),
            "idxAction": summedQuiet(formatCompaction('index', database.totalIndexSize, database.totalIndexBytesReusable, {
               "incomplete": database.totalIndexBytesReusableComplete === false
            }))
         };
      }
      const collectionLabels = collections.map(collectionAction);
      const indexLabels = collections.flatMap(collection => (collection.indexes || []).map(indexAction));
      return {
         "nsAction": rollupAdvice(collectionLabels, { summarize }),
         "idxAction": rollupAdvice(indexLabels, { summarize })
      };
   }

   function dbPathAdvice(dbStats = {}, { summarizeIndexes = false } = {}) {
      const databases = dbStats.databases || [];
      const own = formatCompaction('dbPath', dbStats.storageSize, dbStats.freeStorageSize, {
         "incomplete": dbStats.freeStorageComplete === false
      });
      const unmeasured = databases.length > 0 && databases.every(database =>
         !(database.collections || []).length && countTotal(database.ncollections) > 0
      );
      if (unmeasured) {
         return {
            "nsAction": rollupAdvice([], { own }),
            "idxAction": summedQuiet(formatCompaction('index', dbStats.totalIndexSize, dbStats.totalIndexBytesReusable, {
               "incomplete": dbStats.totalIndexBytesReusableComplete === false
            }))
         };
      }
      const collectionLabels = [];
      const indexLabels = [];
      databases.forEach(database => {
         (database.collections || []).forEach(collection => {
            collectionLabels.push(collectionAction(collection));
            (collection.indexes || []).forEach(index => indexLabels.push(indexAction(index)));
         });
      });
      return {
         "nsAction": rollupAdvice(collectionLabels, { own, "summarize": false }),
         "idxAction": rollupAdvice(indexLabels, { "summarize": summarizeIndexes })
      };
   }

   function consumptionAdvice(stats = {}) {
      /*
       *  Total is not a resync target. Blank when this scope has targeted
       *  work, including a dbPath resync already printed on All namespaces.
       */
      const path = dbPathAdvice(stats);
      if (isWorkAction(path.nsAction) || isWorkAction(path.idxAction)) return '';
      if (actionKey(path.nsAction) === '' || actionKey(path.idxAction) === '') return '';
      const databases = stats.databases || [];
      for (let i = 0; i < databases.length; i++) {
         const row = databaseAdvice(databases[i], false);
         if (isWorkAction(row.nsAction) || isWorkAction(row.idxAction)) return '';
         if (actionKey(row.nsAction) === '' || actionKey(row.idxAction) === '') return '';
      }
      const labels = [];
      databases.forEach(database => {
         (database.collections || []).forEach(collection => {
            labels.push(collectionAction(collection));
            (collection.indexes || []).forEach(index => labels.push(indexAction(index)));
         });
      });
      return rollupAdvice(labels, { "own": path.nsAction });
   }

   function clusterConsumptionAdvice(topology) {
      const advice = mongodStatsNodes(topology).map(node => consumptionAdvice(node.stats || {}));
      if (advice.some(label => actionKey(label) === '')) return '';
      return rollupAdvice(advice);
   }

   function printRollupRows({
      shards = [], dataSize, compression, storageSize, freeStorageSize, objects,
      namespaces, nindexes, totalIndexSize, totalIndexBytesReusable,
      nsLabel, idxLabel, nsAction = '', idxAction = '',
      freeIncomplete = false, idxIncomplete = false, showCompaction = true
   } = {}) {
      /*
       *  Shared DB / dbPath namespace + index subtotal rows (sharded or not).
       *  nsAction / idxAction are the targeted rollup words. A blank action
       *  means the work is on a narrower row.
       */
      const nsMetrics = metricsCols({
         dataSize, compression, storageSize, freeStorageSize, objects, "compaction": nsAction,
         "lowerBound": freeIncomplete, showCompaction
      });
      const idxMetrics = metricsCols({
         "storageSize": totalIndexSize,
         "freeStorageSize": totalIndexBytesReusable,
         "compaction": idxAction,
         "mode": 'indexRollup',
         "lowerBound": idxIncomplete,
         showCompaction
      });
      if (shards.length > 0 && Array.isArray(namespaces) && Array.isArray(nindexes)) {
         console.log(`[bold][green]${nsLabel}:[/]`);
         printStatsLine(nsMetrics);
         console.log(formatShardCounts(shards, namespaces));
         console.log(`[bold][green]${idxLabel}:[/]`);
         printStatsLine(idxMetrics);
         console.log(formatShardCounts(shards, nindexes));
      } else {
         console.log(`[bold][green]${nsLabel}:[/] [white]${JSON.stringify(namespaces)}[/]`);
         printStatsLine(nsMetrics);
         console.log(`[bold][green]${idxLabel}:[/] [white]${JSON.stringify(nindexes)}[/]`);
         printStatsLine(idxMetrics);
      }
   }

   function printCollHeader(collTotal = 0) {
      printRule('light');
      console.log(`[bold][green]Collections:[/] ${collTotal}`);
      return;
   }

   function printStatsLine(metrics) {
      console.log(`${statsIndent}${metrics}`);
   }

   function printColumnHeader({ compaction = true } = {}) {
      printStatsLine(`[bold][green]${columnHeaders({ compaction })}[/]`);
   }

   function printNSHeader(nsTotal = 0, { leadBlank = true } = {}) {
      if (leadBlank) console.log('');
      printRule('heavy');
      console.log(`[bold][green]Namespaces (collections): ${nsTotal}[/]`);
      printColumnHeader({ "compaction": leafCompactionColumns() });
      return;
   }

   function printCollection(collection = {}) {
      const { name, dataSize, compression, compressor, storageSize, freeStorageSize, objects, allocUnit, internalPageSize } = collection;
      const stub = isUnauthorizedCollection({ name }) || isUnavailableCollection({ name });
      const incomplete = collection.freeStorageComplete === false;
      const compaction = collectionAction(collection);
      printRule('light');
      console.log(`╰>[cyan] ${name}[/]`);
      printStatsLine(metricsCols({ dataSize, compression, compressor, storageSize, freeStorageSize, objects, compaction, stub, "allocUnit": allocUnit || internalPageSize, "lowerBound": incomplete, "showCompaction": leafCompactionColumns() }));
      return;
   }

   function printNamespace(namespace = {}) {
      const { namespace: ns, name, dataSize, compression, compressor, storageSize, freeStorageSize, objects, allocUnit, internalPageSize } = namespace;
      const stub = isUnauthorizedCollection({ "name": name || ns }) || isUnavailableCollection({ "name": name || ns });
      const incomplete = namespace.freeStorageComplete === false;
      const compaction = collectionAction(namespace);
      printRule('light');
      console.log(`╰>[cyan] ${ns}[/]`);
      printStatsLine(metricsCols({ dataSize, compression, compressor, storageSize, freeStorageSize, objects, compaction, stub, "allocUnit": allocUnit || internalPageSize, "lowerBound": incomplete, "showCompaction": leafCompactionColumns() }));
      return;
   }

   function printViewHeader(viewTotal = 0) {
      printRule('light');
      console.log(`[bold][green]Views:[/] ${viewTotal}`);
      return;
   }

   function printView(viewName = 'unknown') {
      printRule('light');
      console.log(`╰>[cyan] ${viewName}[/]`);
      return;
   }

   function printIndex(index = {}) {
      const { name, storageSize, freeStorageSize } = index;
      const incomplete = index.freeStorageComplete === false;
      const compaction = indexAction(index);
      console.log(`  [bright black]${'━'.repeat(Math.max(0, termWidth - 2))}[/]`);
      console.log(`  ╰» ${name}`);
      printStatsLine(metricsCols({ storageSize, freeStorageSize, compaction, "mode": 'indexRow', "lowerBound": incomplete, "showCompaction": leafCompactionColumns() }));
      return;
   }

   function printDbHeader({ name } = {}, { leadBlank = true } = {}) {
      if (leadBlank) console.log('');
      printRule('heavy');
      console.log(`[bold][green]Database:[/] [cyan]${name || ''}[/]`);
      printColumnHeader({ "compaction": dbTableCompactionColumns() });
      return;
   }

   function printDb(database = {}, { header = false } = {}) {
      const {
         shards, dataSize, compression, storageSize, freeStorageSize, objects, namespaces, nindexes, totalIndexSize, totalIndexBytesReusable,
         freeStorageComplete, totalIndexBytesReusableComplete
      } = database;
      const advice = databaseAdvice(database, outputVerbosity() === 'summary');
      printRule('light');
      /*
       *  Summary prints this header on the database banner, then the rollup.
       *  Full listings put collections between that banner and the subtotals,
       *  so the header is repeated here.
       */
      if (header) printColumnHeader({ "compaction": dbTableCompactionColumns() });
      printRollupRows({
         shards, dataSize, compression, storageSize, freeStorageSize, objects,
         namespaces, nindexes, totalIndexSize, totalIndexBytesReusable,
         "nsLabel": 'Namespaces subtotal',
         "idxLabel": 'Indexes subtotal',
         "nsAction": advice.nsAction,
         "idxAction": advice.idxAction,
         "freeIncomplete": freeStorageComplete === false,
         "idxIncomplete": totalIndexBytesReusableComplete === false,
         "showCompaction": dbTableCompactionColumns()
      });
      printRule('heavy');
      return;
   }

   function printFreeStorageFootnote({
      freeStorageSize, totalIndexBytesReusable,
      freeStorageSizeSource, totalIndexBytesReusableSource,
      freeStorageComplete, totalIndexBytesReusableComplete,
      catalogCoverageComplete, databases
   } = {}) {
      const hide = hidesDbStatsFreeStorage();
      const rolled = freeStorageSizeSource === 'collStatsRollup'
         || totalIndexBytesReusableSource === 'collStatsRollup';
      const incomplete = freeStorageComplete === false || totalIndexBytesReusableComplete === false;
      const unknown = !freeStorageKnown(freeStorageSize) || !freeStorageKnown(totalIndexBytesReusable);
      const listingIncomplete = catalogCoverageComplete === false
         || (databases || []).some(d => d.catalogCoverageComplete === false);

      if (hide && rolled && incomplete) {
         printFoot('NOTE', '* Free blocks rolled up from collection WiredTiger stats; db.stats() omits reusable bytes on this tier. Totals may exclude unauthorized or filtered namespaces and are a lower bound.');
         return;
      }
      if (hide && rolled) {
         printFoot('NOTE', 'Free blocks rolled up from collection WiredTiger stats; db.stats() omits reusable bytes on this tier.');
         return;
      }
      if (hide && unknown) {
         printFoot('WARN', 'Free blocks / reuse unavailable (WiredTiger free-space stats hidden on this tier)');
         return;
      }
      if (incomplete) {
         printFoot('NOTE', '* Database and dbPath totals are a rollup of listed collections; they exclude filtered or unauthorized namespaces and are a lower bound.');
         return;
      }
      if (listingIncomplete) {
         printFoot('NOTE', 'Listed collections may omit filtered or unauthorized namespaces; database and dbPath totals are db.stats().');
      }
   }

   function printDirectShardNotes(dbStats = {}) {
      const warnings = dbStats.gatherWarnings || [];
      warnings.forEach(w => {
         if (!w || !w.code) return;
         if (w.code === 'directShardOperationsAssumed') {
            printFoot('NOTE', w.message);
         } else if (w.code === 'directShardOperationsRequired'
            || w.code === 'directShardOperationsRevokeFailed') {
            printFoot('WARN', w.message);
         }
      });
   }

   function nodeDbPath(node) {
      if (node && node.stats && node.stats.dbPath) return node.stats.dbPath;
      return (node && node.dbPath) || '';
   }

   function nodeShardLabel(node = {}) {
      if (isConfigSvrNode(node)) return 'config';
      if (Array.isArray(node.shards) && node.shards.length === 1) return String(node.shards[0]);
      return '';
   }

   function nodeIdentityFields(node = {}) {
      return {
         "host": String(node.instance || node.hostname || 'unknown'),
         "role": String(node.role || ''),
         "proc": String(node.proc || ''),
         "shard": nodeShardLabel(node),
         "path": String(nodeDbPath(node) || ''),
         "connecting": node.connecting === true,
         "error": node.error || ''
      };
   }

   function formatNodeIdentity(node, { indent = '', layout = 'inline' } = {}) {
      const f = nodeIdentityFields(node);
      if (layout === 'stack') {
         /*
          *  Host on its own line. Role, Type, and dbPath follow, indented
          *  six spaces. Shard is included when the node has one.
          *  "* " on the connecting host, two spaces otherwise, so the
          *  host names line up.
          */
         const mark = f.connecting ? '[green]*[/] ' : '  ';
         const fieldIndent = '      ';
         const field = (label, value) => `${fieldIndent}[bold][green]${label}:[/] [cyan]${value}[/]`;
         const lines = [
            `${indent}${mark}[cyan]${f.host}[/]`,
            field('Role', f.role),
            field('Type', f.proc)
         ];
         if (f.shard) lines.push(field('Shard', f.shard));
         lines.push(field('dbPath', f.path));
         if (f.error) lines.push(`${fieldIndent}[red]${f.error}[/]`);
         return lines.join('\n');
      }
      /*
       *  Node banner. Comma between fields, no column pad. The
       *  connecting host keeps the star. An empty field is left out.
       */
      const parts = [];
      if (f.host) parts.push(`[cyan]${f.host}[/]`);
      const field = (label, value) => {
         if (value) parts.push(`[bold][green]${label}:[/] [cyan]${value}[/]`);
      };
      field('Role', f.role);
      field('Type', f.proc);
      field('Shard', f.shard);
      field('dbPath', f.path);
      if (f.error) parts.push(`[red]${f.error}[/]`);
      const star = f.connecting ? '[green]*[/] ' : '';
      return `${indent}${star}${parts.join(', ')}`;
   }

   function printNodeBanner(node = {}) {
      console.log('');
      printRule('heavy');
      console.log(`[bold][green]Node:[/] ${formatNodeIdentity(node)}`);
   }

   function combinedStorageSize(stats = {}) {
      return (+stats.storageSize || 0) + (+stats.totalIndexSize || 0);
   }

   function combinedFreeStorageSize(stats = {}) {
      if (!freeStorageKnown(stats.freeStorageSize)
         || !freeStorageKnown(stats.totalIndexBytesReusable)) return null;
      return +stats.freeStorageSize + +stats.totalIndexBytesReusable;
   }

   function printTotalConsumption(stats = {}, label = 'Total', compaction, { header = false } = {}) {
      const storageSize = combinedStorageSize(stats);
      const freeStorageSize = combinedFreeStorageSize(stats);
      const incomplete = stats.freeStorageComplete === false
         || stats.totalIndexBytesReusableComplete === false;
      console.log(`[bold][green]${label}:[/]`);
      if (header) printColumnHeader();
      printStatsLine(metricsCols({
         storageSize,
         freeStorageSize,
         "objects": stats.objects,
         "compaction": compaction == null ? consumptionAdvice(stats) : compaction,
         "mode": 'totalRow',
         "lowerBound": incomplete
      }));
   }

   function printFilesystemLine(stats = {}, label = 'Filesystem volume') {
      const used = jsonNumber(stats.fsUsedSize);
      const total = jsonNumber(stats.fsTotalSize);
      if (used == null || total == null || !(total > 0)) return false;
      const free = total - used;
      const pct = formatPct(used, total).trim();
      console.log(`[bold][green]${label}:[/]`);
      console.log(`   [cyan]${formatUnit(used)}[/] used / [cyan]${formatUnit(total)}[/] capacity (${pct} used)`);
      console.log(`   [cyan]${formatUnit(free)}[/] free`);
      return true;
   }

   function clusterStorageScopeNote() {
      /*
       *  Footer copy for the cluster consumption rollup (tabular + HTML).
       *  Size on disk / totalSize is WiredTiger collection+index files.
       */
      return 'These totals are WiredTiger collection and index storage. Logs, binaries, journals, and FTDC add further disk use.';
   }

   function printClusterConsumption(topology) {
      const stats = clusterConsumptionStats(topology);
      if (!stats) return false;
      const n = mongodStatsNodes(topology).length;
      console.log('');
      printTotalConsumption(stats, `Cluster consumption (total, ${n} dbPaths)`, clusterConsumptionAdvice(topology), { "header": true });
      printFoot('NOTE', clusterStorageScopeNote());
      const vols = stats.fsVolumeCount;
      const fsLabel = (vols > 0 && vols !== n)
         ? `Filesystem volumes (${vols} unique)`
         : 'Filesystem volumes';
      printFilesystemLine(stats, fsLabel);
      return true;
   }

   function printTopologyMembers(topology) {
      const nodes = (topology && Array.isArray(topology.nodes)) ? topology.nodes : [];
      if (!nodes.length) return false;
      const cluster = topology.cluster || {};
      const kind = cluster.kind || '';
      const setName = cluster.setName;
      if (kind === 'replSet') {
         const name = setName || 'replSet';
         console.log(`[bold][green]Replica set:[/] [cyan]${name}[/]  [bold][green]Members:[/] [cyan]${nodes.length}[/]  [bold][green]Version:[/] [cyan]${mongodVersionLabel()}[/]`);
      } else if (kind === 'sharded') {
         const shardIds = Array.isArray(cluster.shardIds) ? cluster.shardIds : [];
         const shardsBit = shardIds.length ? `   [bold][green]Shards:[/] ${JSON.stringify(shardIds)}` : '';
         const configBit = cluster.configSetName
            ? `   [bold][green]Config:[/] [cyan]${cluster.configSetName}[/]`
            : '';
         console.log(`[bold][green]Sharded cluster[/]   [bold][green]Nodes:[/] [cyan]${nodes.length}[/]   [bold][green]Version:[/] [cyan]${mongodVersionLabel()}[/]${shardsBit}${configBit}`);
      } else if (kind) {
         console.log(`[bold][green]Topology:[/] [cyan]${kind}[/]   [bold][green]Nodes:[/] [cyan]${nodes.length}[/]   [bold][green]Version:[/] [cyan]${mongodVersionLabel()}[/]`);
      } else {
         console.log(`[bold][green]Nodes:[/] [cyan]${nodes.length}[/]   [bold][green]Version:[/] [cyan]${mongodVersionLabel()}[/]`);
      }
      const repl = kind === 'replSet';
      nodes.forEach(node => {
         console.log(formatNodeIdentity(node, {
            "layout": 'stack',
            "indent": repl ? ' ' : '  '
         }));
      });
      return true;
   }

   function printDatabaseTables(dbStats = {}, { leadBlank = true } = {}) {
      const verb = outputVerbosity();
      if (verb === 'summary') {
         projectDatabases(dbStats.databases || []).forEach(database => {
            printDbHeader(database, { leadBlank });
            leadBlank = true;
            printDb(database);
         });
         return;
      }
      projectCollectionsByDatabase(dbStats).forEach(({ database, collections }) => {
         printDbHeader(database, { leadBlank });
         leadBlank = true;
         printCollHeader(collections.length);
         collections.forEach(collection => {
            printCollection(collection);
            projectIndexes(collection).forEach(printIndex);
         });
         if (verb === 'full' && !limitActive()) {
            const views = database.views || [];
            printViewHeader(views.length);
            views.forEach(({ name }) => printView(name));
         }
         printDb(database, { "header": true });
      });
   }

   function printNamespaceTables(dbStats = {}, { leadBlank = true } = {}) {
      /*
       *  Copy rows — do not mutate live collection objects.
       */
      const verb = outputVerbosity();
      let namespaces = (dbStats.databases || []).flatMap(database =>
         (database.collections || []).map(collection => ({
            "namespace": database.name + '.' + collection.name,
            "name": collection.name,
            "dataSize": collection.dataSize,
            "compression": collection.compression,
            "compressor": collection.compressor,
            "storageSize": collection.storageSize,
            "freeStorageSize": collection.freeStorageSize,
            "freeStorageComplete": collection.freeStorageComplete,
            "objects": collection.objects,
            "indexes": collection.indexes,
            "allocUnit": collection.allocUnit,
            "internalPageSize": collection.internalPageSize
         }))
      );
      if (verb === 'compactonly') {
         namespaces = namespaces.filter(collectionHasCompactable);
      }
      namespaces = namespaces.filter(ns => rowMeetsLimit(ns, 'collection'));
      const ranked = (limitN() > 0)
         ? stableSort(namespaces, printerRank('namespace')).slice(0, limitN())
         : stableSort(namespaces, sortBy('namespace'));

      printNSHeader(ranked.length, { leadBlank });
      ranked.forEach(namespace => {
         printNamespace(namespace);
         if (verb === 'summary') return;
         projectIndexes(namespace).forEach(printIndex);
      });
   }

   function printDbPath(dbStats = {}, { hostLine = true, summarizeIndexes = false } = {}) {
      const {
         dbPath, shards = [], proc, hostname, compression, dataSize, storageSize, freeStorageSize, objects, namespaces, nindexes, totalIndexSize, totalIndexBytesReusable,
         freeStorageComplete, totalIndexBytesReusableComplete
      } = dbStats;
      const advice = dbPathAdvice(dbStats, { summarizeIndexes });
      console.log('');
      printRule('heavy');
      console.log('[bold][green]dbPath totals[/]');
      printColumnHeader();
      printRule('light');
      printRollupRows({
         shards, dataSize, compression, storageSize, freeStorageSize, objects,
         namespaces, nindexes, totalIndexSize, totalIndexBytesReusable,
         "nsLabel": 'All namespaces',
         "idxLabel": 'All indexes',
         "nsAction": advice.nsAction,
         "idxAction": advice.idxAction,
         "freeIncomplete": freeStorageComplete === false,
         "idxIncomplete": totalIndexBytesReusableComplete === false
      });
      printTotalConsumption(dbStats);
      printRule('heavy');
      printFilesystemLine(dbStats);
      const topology = dbStats.topology;
      const nodeCount = (topology && Array.isArray(topology.nodes)) ? topology.nodes.length : 0;
      if (hostLine) {
         if (nodeCount > 1) {
            printTopologyMembers(topology);
            printClusterConsumption(topology);
         } else {
            console.log(`[bold][green]Hostname:[/] [cyan]${hostname}[/]   [bold][green]Type:[/] [cyan]${proc}[/]   [bold][green]Version:[/] [cyan]${mongodVersionLabel()}[/]   [bold][green]dbPath:[/] [cyan]${dbPath}[/]`);
            if (shards.length > 0) {
               console.log(`[bold][green]Shards:[/] ${JSON.stringify(shards)}`);
            }
         }
      }
      printFreeStorageFootnote(dbStats);
      if (dbStats.catalogFallback === true) {
         printFoot('NOTE', 'Catalog listing used listCollections; $listCatalog/$listClusterCatalog was unavailable or unauthorized.');
      }
      if (hostLine) printDirectShardNotes(dbStats);
      printRule('heavy');
      console.log('');
      return;
   }

   function printExpandedNodes(dbStats, printBody) {
      /*
       *  topology.depth expanded: one catalog table per materialized node.
       */
      const topology = dbStats.topology;
      const nodes = (topology && topology.nodes) || [];
      if (!topologyDepthExpanded()) return false;
      if (!nodes.some(n => n && n.connecting !== true && n.stats)) return false;
      const summarizeIndexes = printBody === printNamespaceTables && outputVerbosity() === 'summary';
      printCompactionLegend();
      nodes.forEach(node => {
         if (!node || (!node.stats && !node.error)) return;
         printNodeBanner(node);
         if (!node.stats) return;
         printBody(node.stats, { "leadBlank": false });
         printDbPath(node.stats, { "hostLine": false, summarizeIndexes });
      });
      if (nodes.length > 1) {
         printRule('heavy');
         printTopologyMembers(topology);
         printClusterConsumption(topology);
         printDirectShardNotes(dbStats);
         printRule('heavy');
      }
      return true;
   }

   function printGatherProfile(profile = {}) {
      /*
       *  Tabular/nsTable footer for output.profile. JSON/html carry the same
       *  object on the contract.
       */
      if (!profile || !Array.isArray(profile.phases)) return;
      const elapsed = Number.isFinite(+profile.elapsedMs) ? (+profile.elapsedMs / 1000).toFixed(1) : '--';
      const pre = Number.isFinite(+profile.preGatherMs) ? (+profile.preGatherMs / 1000).toFixed(1) : '--';
      const since = Number.isFinite(+profile.sinceScriptMs) ? (+profile.sinceScriptMs / 1000).toFixed(1) : '--';
      console.log(`[cyan]PROFILE[/]  elapsed ${elapsed}s  preGather ${pre}s  sinceScript ${since}s  concurrency ${profile.concurrency}  catalog ${profile.catalogBuilder || '?'}  fallback=${profile.catalogFallback === true}`);
      profile.phases.forEach(p => {
         const bits = [`${p.ms}ms`];
         if (p.node && p.node !== 'connecting') bits.push(p.node);
         if (p.kind) bits.push(p.kind);
         if (p.builder) bits.push(p.builder);
         if (p.fallback === true) bits.push('fallback');
         if (Number.isFinite(+p.n)) bits.push(`n=${p.n}`);
         if (Number.isFinite(+p.count)) bits.push(`n=${p.count}`);
         if (Number.isFinite(+p.concurrency)) bits.push(`run=${p.concurrency}`);
         if (Number.isFinite(+p.entries)) bits.push(`entries=${p.entries}`);
         console.log(`  ${String(p.name).padEnd(18)} ${bits.join('  ')}`);
      });
      const printDist = (label, dist, idKey) => {
         if (!dist || !dist.n) return;
         console.log(`  ${label.padEnd(18)} n=${dist.n}  min=${dist.minMs}  p50=${dist.p50Ms}  p95=${dist.p95Ms}  max=${dist.maxMs}  sum=${dist.sumMs}  overlap=${dist.overlap}x`);
         (dist.slowest || []).slice(0, 8).forEach(s => {
            const ident = s[idKey] || '';
            console.log(`    ${String(s.ms).padStart(6)}ms  ${ident}${s.node && s.node !== 'connecting' ? '  ' + s.node : ''}`);
         });
      };
      printDist('dbStats dist', profile.dbStats, 'db');
      printDist('collStats dist', profile.collStats, 'ns');
      console.log('');
   }

   /*
    *  HTML
    */

   function tableOut(dbStats = {}) {
      /*
       *  Print plain tabular report
       */
      if (printExpandedNodes(dbStats, printDatabaseTables)) return;
      printCompactionLegend();
      printDatabaseTables(dbStats);
      printDbPath(dbStats);
   }

   function nsTableOut(dbStats = {}) {
      /*
       *  Print aggregated namespaces tabular report.
       */
      if (printExpandedNodes(dbStats, printNamespaceTables)) return;
      printCompactionLegend();
      printNamespaceTables(dbStats);
      printDbPath(dbStats, { "summarizeIndexes": outputVerbosity() === 'summary' });
   }

   /*
    *  HTML
    */
   function htmlEsc(s) {
      return String(s == null ? '' : s)
         .replace(/&/g, '&amp;')
         .replace(/</g, '&lt;')
         .replace(/>/g, '&gt;')
         .replace(/"/g, '&quot;');
   }

   function htmlReportBoot() {
      const pack = window.__DBSTATS || {};
      const data = pack.payload || {};
      const ui = pack.ui || {};
      const root = document.getElementById('report');
      const verbSel = document.getElementById('verbosity');

      function esc(s) {
         return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
      }

      function fmtBytes(n) {
         if (n == null || n === '' || !Number.isFinite(+n)) return 'N/A';
         const sign = +n < 0 ? '-' : '';
         let v = Math.abs(+n);
         const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
         let i = 0;
         while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
         const t = i === 0 ? String(Math.round(v)) : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);
         return sign + t + ' ' + units[i];
      }

      function fmtPct(n) {
         if (n == null || !Number.isFinite(+n)) return 'N/A';
         const pct = 100 * +n;
         const sign = pct < 0 ? '-' : '';
         const [ints, frac] = Math.abs(pct).toFixed(1).split('.');
         return sign + ints.padStart(2, ' ') + '.' + frac + '%';
      }

      function fmtRatio(n) {
         if (n == null || !Number.isFinite(+n)) return 'N/A';
         const abs = Math.abs(+n);
         let places = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
         const rounded = Number(abs.toFixed(places));
         if (places > 0 && rounded >= 100) places = 0;
         else if (places > 1 && rounded >= 10) places = 1;
         return Number(+n).toFixed(places) + ':1';
      }

      function htmlCompression(row) {
         const ratio = +row.compression;
         const codec = row.compressor ? String(row.compressor) : '';
         const noPayload = row.dataSize != null && !(+row.dataSize > 0)
            && Number.isFinite(ratio) && ratio === 0;
         if (noPayload && codec) return codec;
         return codec ? fmtRatio(row.compression) + ' ' + codec : fmtRatio(row.compression);
      }

      function fmtNum(n) {
         if (n == null || n === '' || !Number.isFinite(+n)) return 'N/A';
         return Number(n).toLocaleString('en-US');
      }

      function fmtCount(n) {
         if (!Array.isArray(n)) return fmtNum(n);
         const shards = data.shards || [];
         return n.map((v, i) => (shards[i] != null ? shards[i] : i) + ': ' + (v == null ? 'N/A' : v)).join(', ');
      }

      function htmlKey(label) {
         return String(label || '').trim();
      }

      function htmlIsWork(label) {
         const key = htmlKey(label);
         return key === 'rebuild' || key === 'compact' || key === 'wait' || key === 'resync';
      }

      function htmlTally(labels) {
         const order = ['rebuild', 'compact', 'wait', 'resync'];
         const counts = {};
         (labels || []).forEach(label => {
            const key = htmlKey(label);
            if (order.indexOf(key) < 0) return;
            counts[key] = (counts[key] || 0) + 1;
         });
         return order.filter(key => counts[key]).map(key => key + ' ×' + counts[key]).join(' ');
      }

      function htmlRollup(labels, own, summarize) {
         /*
          *  Same rule as the terminal. Resync only when this row's own
          *  label is resync. Summary lists targeted counts. Blank when the
          *  narrower rows are on the page. null renders as an em dash.
          */
         if (htmlIsWork(own)) return htmlKey(own);
         const works = (labels || []).map(htmlKey).filter(htmlIsWork);
         if (!works.length) {
            const keys = (labels || []).map(htmlKey).filter(Boolean);
            if (htmlKey(own) === 'N/A' && keys.every(key => key === 'N/A')) return 'N/A';
            if (keys.length && keys.every(key => key === 'N/A')) return 'N/A';
            return null;
         }
         return summarize ? htmlTally(works) : '';
      }

      function dbAdvice(db) {
         const cols = (db && db.collections) || [];
         const summarize = verb() === 'summary';
         const idxLabels = cols.flatMap(c => ((c && c.indexes) || []).map(idx => idx && idx.compaction));
         return {
            "compaction": htmlRollup(cols.map(c => c && c.compaction), '', summarize),
            "idxCompaction": htmlRollup(idxLabels, '', summarize)
         };
      }

      function payloadActionLabels() {
         const cols = [];
         const idxs = [];
         (data.databases || []).forEach(db => {
            (db.collections || []).forEach(c => {
               cols.push(c && c.compaction);
               (c.indexes || []).forEach(idx => idxs.push(idx && idx.compaction));
            });
         });
         return { cols, idxs };
      }

      function clusterAdviceLabel() {
         const topo = data.topology || {};
         const nodes = topo.nodes || [];
         let work = false;
         const labels = [];
         nodes.forEach(node => {
            const stats = (node && node.stats) || {};
            if (htmlIsWork(stats.compaction)) work = true;
            if (stats.compaction) labels.push(stats.compaction);
            (node.databases || []).forEach(db => {
               (db.collections || []).forEach(c => {
                  if (htmlIsWork(c.compaction)) work = true;
                  if (c.compaction) labels.push(c.compaction);
                  (c.indexes || []).forEach(idx => {
                     if (htmlIsWork(idx && idx.compaction)) work = true;
                     if (idx && idx.compaction) labels.push(idx.compaction);
                  });
               });
            });
         });
         if (!ui.topologyExpanded) {
            (data.databases || []).forEach(db => {
               (db.collections || []).forEach(c => {
                  if (htmlIsWork(c.compaction)) work = true;
                  (c.indexes || []).forEach(idx => {
                     if (htmlIsWork(idx && idx.compaction)) work = true;
                  });
               });
            });
         }
         if (work) return '';
         return htmlRollup(labels, '', false);
      }

      function fmtCompaction(label) {
         if (label == null) return '—';
         const text = String(label).trim();
         return text ? text : '';
      }

      function compactionRank(label) {
         const parts = String(label || '').trim().split(/\s+/);
         let rank = 0;
         let any = false;
         parts.forEach(part => {
            let r = 0;
            if (part === 'resync') r = 4;
            else if (part === 'rebuild') r = 3;
            else if (part === 'compact') r = 2;
            else if (part === 'wait') r = 1;
            else return;
            any = true;
            if (r > rank) rank = r;
         });
         return any ? rank : '';
      }

      function adviceRank(o, kind) {
         if (kind === 'db' && o && Array.isArray(o.collections) && o.collections.length) {
            let max = 0;
            let any = false;
            o.collections.forEach(c => {
               const labels = [c && c.compaction].concat(((c && c.indexes) || []).map(idx => idx && idx.compaction));
               labels.forEach(label => {
                  const rank = compactionRank(label);
                  if (rank === '' || rank == null) return;
                  any = true;
                  if (rank > max) max = rank;
               });
            });
            return any ? max : '';
         }
         return compactionRank(o && o.compaction);
      }

      function verb() {
         return (verbSel && verbSel.value) || ui.verbosity || 'full';
      }

      function limitCfg() {
         return ui.limit || {};
      }

      function htmlLimitN() {
         const n = Math.floor(+limitCfg().n);
         return n > 0 ? n : 0;
      }

      function htmlLimitFloor(key) {
         const v = +limitCfg()[key];
         return (Number.isFinite(v) && v > 0) ? v : 0;
      }

      function htmlLimitActive() {
         if (htmlLimitN() > 0) return true;
         return ['dataSize', 'storageSize', 'freeStorageSize', 'reuse', 'compression', 'objects']
            .some(key => htmlLimitFloor(key) > 0);
      }

      function meetsLimit(o, kind) {
         const dataSize = htmlLimitFloor('dataSize');
         const storageSize = htmlLimitFloor('storageSize');
         const freeStorageSize = htmlLimitFloor('freeStorageSize');
         let reuse = htmlLimitFloor('reuse');
         const compression = htmlLimitFloor('compression');
         const objects = htmlLimitFloor('objects');
         const known = (n) => n != null && n !== '' && Number.isFinite(+n);
         if (kind === 'index') {
            if (storageSize && !(+o.storageSize >= storageSize)) return false;
            if (freeStorageSize && (!known(o.freeStorageSize) || !(+o.freeStorageSize >= freeStorageSize))) return false;
            if (reuse) {
               if (reuse > 1) reuse = reuse / 100;
               if (o.reuse == null || !(+o.reuse >= reuse)) return false;
            }
            return true;
         }
         if (dataSize && !(+o.dataSize >= dataSize)) return false;
         if (storageSize && !(+o.storageSize >= storageSize)) return false;
         if (freeStorageSize) {
            let free = known(o.freeStorageSize) ? +o.freeStorageSize : null;
            if (kind === 'db') {
               const idx = known(o.totalIndexBytesReusable) ? +o.totalIndexBytesReusable : null;
               if (free == null && idx == null) return false;
               free = (free || 0) + (idx || 0);
            }
            if (free == null || !(free >= freeStorageSize)) return false;
         }
         if (reuse) {
            if (reuse > 1) reuse = reuse / 100;
            if (o.reuse == null || !(+o.reuse >= reuse)) return false;
         }
         if (compression && (o.compression == null || !(+o.compression >= compression))) return false;
         if (objects && !(+o.objects >= objects)) return false;
         return true;
      }

      function hotFree(o, kind) {
         const a = (o && o.freeStorageSize != null && Number.isFinite(+o.freeStorageSize)) ? +o.freeStorageSize : null;
         if (kind !== 'db') return a == null ? NaN : a;
         const b = (o && o.totalIndexBytesReusable != null && Number.isFinite(+o.totalIndexBytesReusable))
            ? +o.totalIndexBytesReusable : null;
         if (a == null && b == null) return NaN;
         return (a || 0) + (b || 0);
      }

      function hotCmp(kind) {
         return (a, b) => {
            const av = hotFree(a, kind), bv = hotFree(b, kind);
            const aOk = Number.isFinite(av), bOk = Number.isFinite(bv);
            if (aOk && bOk && av !== bv) return bv - av;
            if (aOk !== bOk) return aOk ? -1 : 1;
            return (adviceRank(b, kind) || 0) - (adviceRank(a, kind) || 0);
         };
      }

      function sortSpec(kind) {
         const sort = ui.sort || {};
         return (kind === 'db') ? sort.db : sort.ns;
      }

      function specCmp(spec, kind) {
         if (!spec || !spec.key) return hotCmp(kind);
         const dir = spec.dir === -1 ? -1 : 1;
         const key = spec.key;
         return (a, b) => {
            const get = (o) => {
               if (!o) return null;
               if (key === 'compaction') {
                  const rank = adviceRank(o, kind);
                  return (rank === '' || rank == null) ? null : rank;
               }
               if (key === 'ns' || key === 'namespace') return o.ns || o.namespace || o.name || '';
               if (key === 'name') return o.name || '';
               if (key === 'idxDataSize') {
                  const storage = (kind === 'db') ? o.totalIndexSize : o.storageSize;
                  const free = (kind === 'db') ? o.totalIndexBytesReusable : o.freeStorageSize;
                  if (storage == null || free == null || !Number.isFinite(+storage) || !Number.isFinite(+free))
                     return null;
                  return +storage - +free;
               }
               return o[key];
            };
            const av = get(a), bv = get(b);
            if (typeof av === 'string' && typeof bv === 'string')
               return dir * av.localeCompare(bv);
            const an = (av == null || av === '') ? NaN : +av;
            const bn = (bv == null || bv === '') ? NaN : +bv;
            const aOk = Number.isFinite(an), bOk = Number.isFinite(bn);
            if (aOk && bOk && an !== bn) return dir * (an - bn);
            if (aOk !== bOk) return aOk ? -1 : 1;
            return 0;
         };
      }

      function applyTop(arr, kind) {
         const filtered = (arr || []).filter(o => meetsLimit(o, kind));
         if (htmlLimitN() <= 0) return filtered;
         return filtered.slice().sort(specCmp(sortSpec(kind), kind)).slice(0, htmlLimitN());
      }

      function td(text, sortVal, cls, unit, title) {
         const v = (sortVal === undefined || sortVal === null || sortVal === '') ? '' : sortVal;
         const tip = (title != null && title !== '') ? title : '';
         return '<td data-v="' + esc(v) + '"'
            + (cls ? ' class="' + cls + '"' : '')
            + (unit ? ' data-unit="' + esc(unit) + '"' : '')
            + (tip ? ' title="' + esc(tip) + '"' : '')
            + '>' + esc(text) + '</td>';
      }

      function emptyTd(cls) {
         return td('', '', cls || 'num');
      }

      function bytesTd(n) {
         const v = (n == null || n === '' || !Number.isFinite(+n)) ? '' : +n;
         return td(fmtBytes(n), v, 'num bytes', 'bytes');
      }

      function freeTd(free, reuse) {
         const v = (free == null || free === '' || !Number.isFinite(+free)) ? '' : +free;
         return td(fmtBytes(free) + ' / ' + fmtPct(reuse), v, 'num free', 'bytes');
      }

      function parseIecBytes(text) {
         const m = String(text || '').match(/([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(EiB|PiB|TiB|GiB|MiB|KiB|B)\b/i);
         if (!m) return NaN;
         const n = +m[1];
         if (!Number.isFinite(n)) return NaN;
         const exp = { b: 0, kib: 1, mib: 2, gib: 3, tib: 4, pib: 5, eib: 6 }[m[2].toLowerCase()];
         return (exp == null) ? NaN : n * Math.pow(1024, exp);
      }

      function cellSortNumber(td) {
         if (!td) return NaN;
         const unit = td.getAttribute('data-unit');
         const raw = td.getAttribute('data-v');
         const n = (raw !== '' && raw != null) ? +raw : NaN;
         const iec = parseIecBytes(td.textContent || '');
         if (unit === 'bytes') return Number.isFinite(n) ? n : iec;
         if (Number.isFinite(iec)) return iec;
         return Number.isFinite(n) ? n : NaN;
      }

      function makeSortable(table) {
         const heads = table.tHead && table.tHead.rows[0] ? table.tHead.rows[0].cells : [];
         for (let c = 0; c < heads.length; c++) {
            heads[c].addEventListener('click', () => {
               const tbody = table.tBodies[0];
               if (!tbody) return;
               const rows = Array.from(tbody.rows);
               const dir = table.dataset.sortCol === String(c) && table.dataset.sortDir === 'asc' ? 'desc' : 'asc';
               table.dataset.sortCol = String(c);
               table.dataset.sortDir = dir;
               for (let i = 0; i < heads.length; i++) heads[i].classList.remove('sort-asc', 'sort-desc');
               heads[c].classList.add(dir === 'asc' ? 'sort-asc' : 'sort-desc');
               rows.sort((a, b) => {
                  const tdA = a.cells[c], tdB = b.cells[c];
                  const an = cellSortNumber(tdA), bn = cellSortNumber(tdB);
                  const aOk = Number.isFinite(an);
                  const bOk = Number.isFinite(bn);
                  let cmp;
                  if (aOk && bOk) cmp = an - bn;
                  else if (aOk !== bOk) cmp = aOk ? -1 : 1;
                  else {
                     const av = (tdA && (tdA.getAttribute('data-v') || tdA.textContent)) || '';
                     const bv = (tdB && (tdB.getAttribute('data-v') || tdB.textContent)) || '';
                     cmp = String(av).localeCompare(String(bv));
                  }
                  return dir === 'asc' ? cmp : -cmp;
               });
               rows.forEach(r => tbody.appendChild(r));
            });
         }
      }

      function headerClass(h) {
         switch (h) {
            case '': return 'mark';
            case 'Node':
            case 'Database':
            case 'Namespace':
            case 'Rollup':
            case 'View':
            case 'Name':
               return 'name ident';
            case 'Index': return 'name idx';
            case 'Role':
            case 'Type':
            case 'Error':
               return 'name';
            case 'dbPath': return 'name path';
            case 'Data size':
            case 'Size on disk': return 'num bytes';
            case 'Compression': return 'num ratio';
            case 'Free / reuse': return 'num free';
            case 'Objects':
            case 'Collections':
            case 'Indexes': return 'num count';
            case 'Compaction':
            case 'Idx compaction': return 'act';
            default: return 'num';
         }
      }

      function catalogSpec(spec = {}) {
         return {
            "index": spec.index === true,
            "dataSize": spec.dataSize !== false,
            "compression": spec.compression !== false,
            "objects": spec.objects !== false,
            "collections": spec.collections !== false,
            "indexes": spec.indexes !== false,
            "compaction": spec.compaction === true,
            "idxCompaction": spec.idxCompaction === true
         };
      }

      function catalogHeaders(nameHeader, spec = {}) {
         /*
          *  Per-table columns: omit cells that are always blank on that
          *  table. Size on disk and Free / reuse stay on every catalog table.
          */
         const s = catalogSpec(spec);
         const cols = [nameHeader];
         if (s.index) cols.push('Index');
         if (s.dataSize) cols.push('Data size');
         if (s.compression) cols.push('Compression');
         cols.push('Size on disk', 'Free / reuse');
         if (s.objects) cols.push('Objects');
         if (s.collections) cols.push('Collections');
         if (s.indexes) cols.push('Indexes');
         if (s.compaction) cols.push('Compaction');
         if (s.idxCompaction) cols.push('Idx compaction');
         return cols;
      }

      function tableHtml(caption, headers, rowHtml) {
         if (!rowHtml) return '';
         const cols = headers.map(h => '<col class="' + headerClass(h) + '">').join('');
         return '<div class="table-wrap"><table class="sortable"><colgroup>' + cols + '</colgroup>'
            + '<caption>' + esc(caption) + '</caption><thead><tr>'
            + headers.map(h => '<th class="' + headerClass(h) + '">' + esc(h) + '</th>').join('')
            + '</tr></thead><tbody>' + rowHtml + '</tbody></table></div>';
      }

      function fsBar(used, total, free, title, note) {
         if (total == null || !Number.isFinite(+total) || !(+total > 0)) return '';
         const u = Number.isFinite(+used) ? +used : 0;
         const t = +total;
         const f = Number.isFinite(+free) ? +free : (t - u);
         const pct = Math.max(0, Math.min(100, (100 * u) / t));
         const hot = pct >= 90 ? ' fs-hot' : (pct >= 75 ? ' fs-warm' : '');
         const head = title || 'Filesystem volume';
         return '<div class="fs' + hot + '">'
            + '<div class="fs-head">' + esc(head) + '</div>'
            + '<div class="fs-track" title="' + esc(pct.toFixed(1) + '% of volume used') + '">'
            + '<div class="fs-fill" style="width:' + pct.toFixed(1) + '%"></div>'
            + '<span class="fs-pct">' + esc(pct.toFixed(1) + '% used') + '</span></div>'
            + '<div class="fs-meta">'
            + '<span><b>Used</b> ' + esc(fmtBytes(u)) + '</span>'
            + '<span><b>Free</b> ' + esc(fmtBytes(f)) + '</span>'
            + '<span><b>Capacity</b> ' + esc(fmtBytes(t)) + '</span></div>'
            + (note ? '<p class="fs-note">' + esc(note) + '</p>' : '')
            + '</div>';
      }

      function collectionVisible(c) {
         if (verb() !== 'compactonly') return true;
         if (c && c.compaction) return true;
         return (c.indexes || []).some(idx => idx && idx.compaction);
      }

      function indexVisible(idx) {
         return verb() !== 'compactonly' || !!(idx && idx.compaction);
      }

      function dbVisible(db) {
         if (verb() !== 'compactonly') return true;
         return (db.collections || []).some(collectionVisible);
      }

      function actClass(label) {
         const parts = String(label || '').trim().split(/\s+/).filter(part =>
            part === 'compact' || part === 'rebuild' || part === 'resync' || part === 'wait'
         );
         if (parts.length === 1) return 'act ' + parts[0];
         return 'act';
      }

      function metricsCells(row, kind, spec = {}) {
         const s = catalogSpec(spec);
         const compact = row.compaction;
         const compactCls = actClass(compact);
         const showLogical = (kind === 'db' || kind === 'ns');
         const unmeasured = row.unauthorized === true || row.unavailable === true;
         let cells = '';
         if (s.dataSize) {
            cells += showLogical ? bytesTd(unmeasured ? null : row.dataSize) : emptyTd('num bytes');
         }
         if (s.compression) {
            cells += showLogical
               ? td(unmeasured ? 'N/A' : htmlCompression(row), unmeasured ? '' : row.compression, 'num ratio')
               : emptyTd('num ratio');
         }
         cells += bytesTd(unmeasured ? null : row.storageSize);
         cells += freeTd(unmeasured ? null : row.freeStorageSize, unmeasured ? null : row.reuse);
         if (s.objects) {
            const show = (kind !== 'index' && kind !== 'idxRollup');
            const count = unmeasured ? null : row.objects;
            cells += show ? td(fmtNum(count), count == null ? '' : count, 'num count') : emptyTd('num count');
         }
         if (s.collections) {
            if (kind === 'index' || kind === 'idxRollup' || kind === 'ns') {
               cells += emptyTd('num count');
            } else {
               cells += td(fmtCount(row.ncollections), Array.isArray(row.ncollections) ? '' : row.ncollections, 'num count');
            }
         }
         if (s.indexes) {
            if (kind === 'index' || kind === 'idxRollup') {
               cells += emptyTd('num count');
            } else {
               const nidx = row.nindexes;
               cells += td(kind === 'ns' ? fmtNum(nidx) : fmtCount(nidx), Array.isArray(nidx) ? '' : nidx, 'num count');
            }
         }
         if (s.compaction) {
            cells += td(fmtCompaction(compact), compactionRank(compact), compactCls);
         }
         if (s.idxCompaction) {
            const idxLabel = (kind === 'index' || kind === 'idxRollup')
               ? null
               : row.idxCompaction;
            cells += td(fmtCompaction(idxLabel), compactionRank(idxLabel), actClass(idxLabel));
         }
         return cells;
      }

      function identCells(name, indexName, nameSort, spec = {}) {
         const s = catalogSpec(spec);
         let cells = td(name, nameSort != null ? nameSort : name, 'name ident', '', name);
         if (s.index) {
            cells += td(indexName || '', indexName || '', 'name idx', '', indexName || '');
         }
         return cells;
      }

      function totalsRow(row, label, kind = 'db', trCls, spec) {
         return '<tr' + (trCls ? ' class="' + esc(trCls) + '"' : '') + '>'
            + identCells(label, '', label, spec) + metricsCells(row || {}, kind, spec) + '</tr>';
      }

      function dbRow(db, spec) {
         const name = db.name || '';
         const row = Object.assign({}, db, dbAdvice(db));
         return '<tr>' + identCells(name, '', name, spec) + metricsCells(row, 'db', spec) + '</tr>';
      }

      function nsRow(c, spec) {
         const ns = c.ns || ((c.db ? c.db + '.' : '') + (c.name || ''));
         const mark = c.unauthorized ? ' (unauthorized)' : (c.unavailable ? ' (unavailable)' : '');
         return '<tr>' + identCells(ns + mark, '', ns, spec) + metricsCells(c, 'ns', spec) + '</tr>';
      }

      function idxRow(c, idx, spec) {
         const ns = c.ns || ((c.db ? c.db + '.' : '') + (c.name || ''));
         const name = idx.name || '';
         return '<tr>' + identCells(ns, name, ns, spec) + metricsCells(idx, 'index', spec) + '</tr>';
      }

      function catalogs() {
         const topo = data.topology || {};
         const nodes = topo.nodes || [];
         if (!ui.topologyExpanded) {
            return [{ "title": null, "databases": data.databases || [], "namespaces": data.namespaces || [] }];
         }
         return nodes.map(node => {
            const dbs = node.connecting ? (data.databases || []) : (node.databases || []);
            return {
               "title": (node.instance || node.hostname || ''),
               "node": node,
               "databases": dbs,
               "namespaces": dbs.flatMap(d => d.collections || [])
            };
         }).filter(block => block.node && (block.node.connecting || (block.databases && block.databases.length) || block.node.error));
      }

      function renderBlock(block) {
         const v = verb();
         const node = block.node || {};
         const dbCols = { "compaction": true, "idxCompaction": true };
         const nsCols = {
            "collections": false,
            "compaction": true,
            "idxCompaction": false
         };
         const idxCols = {
            "index": true,
            "dataSize": false,
            "compression": false,
            "objects": false,
            "collections": false,
            "indexes": false,
            "compaction": true,
            "idxCompaction": false
         };
         let html = '<section class="panel">';
         if (block.title || block.node) {
            const sub = [node.role, node.proc, node.dbPath].filter(Boolean).join(' · ');
            html += '<h2>' + esc(block.title || '')
               + (sub ? '<span class="sub">' + esc(sub) + '</span>' : '') + '</h2>';
            if (node.error) html += '<p class="alert">' + esc(node.error) + '</p>';
         }
         let dbs = (block.databases || []).filter(dbVisible);
         if (v === 'summary') {
            dbs = applyTop(dbs, 'db');
            html += tableHtml('Databases', catalogHeaders('Database', dbCols), dbs.map(db => dbRow(db, dbCols)).join(''));
            html += '</section>';
            return html;
         }
         let nss = dbs.flatMap(d => d.collections || []).filter(collectionVisible);
         nss = applyTop(nss, 'ns');
         const keep = {};
         nss.forEach(c => { keep[c.db || ''] = true; });
         dbs = dbs.filter(d => keep[d.name || '']);
         html += tableHtml('Databases', catalogHeaders('Database', dbCols), dbs.map(db => dbRow(db, dbCols)).join(''));
         html += tableHtml('Namespaces (collections)', catalogHeaders('Namespace', nsCols), nss.map(c => nsRow(c, nsCols)).join(''));
         const idxHtml = nss.flatMap(c => (c.indexes || []).filter(indexVisible).filter(idx => meetsLimit(idx, 'index')).map(idx => idxRow(c, idx, idxCols))).join('');
         html += tableHtml('Indexes', catalogHeaders('Namespace', idxCols), idxHtml);
         if (v === 'full' && !htmlLimitActive()) {
            const views = dbs.flatMap(d => (d.views || []).map(x => {
               const ns = x.ns || ((d.name ? d.name + '.' : '') + (x.name || ''));
               return '<tr>' + td(ns, ns, 'name ident') + '</tr>';
            })).join('');
            html += tableHtml('Views', ['View'], views);
         }
         html += '</section>';
         return html;
      }

      function nodeShard(node) {
         if (node && node.configsvr) return 'config';
         if (Array.isArray(node.shards) && node.shards.length === 1) return String(node.shards[0]);
         return '';
      }

      function renderTopology() {
         const topo = data.topology || {};
         const nodes = topo.nodes || [];
         if (!nodes.length) return '';
         const showShard = topo.kind === 'sharded' && nodes.some(n => nodeShard(n));
         const head = (topo.kind === 'replSet')
            ? ('Replica set ' + (topo.setName || '') + ' — ' + nodes.length + ' members')
            : (topo.kind === 'sharded')
               ? ('Sharded cluster — ' + nodes.length + ' nodes'
                  + ((topo.shardIds || []).length ? ' — shards ' + JSON.stringify(topo.shardIds) : '')
                  + (topo.configSetName ? ' — config ' + JSON.stringify(topo.configSetName) : ''))
               : ('Topology ' + (topo.kind || '') + ' — ' + nodes.length + ' nodes');
         let rows = nodes.map(node => {
            const host = node.instance || node.hostname || '';
            const mark = node.connecting ? '*' : '';
            const stats = node.stats || {};
            const role = node.role || '';
            const shard = nodeShard(node);
            return '<tr' + (node.connecting ? ' class="connecting"' : '') + '>'
               + td(mark, mark, 'name mark-cell')
               + td(host, host, 'name ident', '', host)
               + td(role, role, 'name role-' + role.replace(/[^A-Za-z0-9_-]/g, ''))
               + td(node.proc || '', node.proc || '', 'name')
               + (showShard ? td(shard, shard, 'name') : '')
               + td(node.dbPath || '', node.dbPath || '', 'name path', '', node.dbPath || '')
               + bytesTd(stats.totalSize != null ? stats.totalSize : stats.storageSize)
               + freeTd(
                  stats.totalFreeStorageSize != null ? stats.totalFreeStorageSize : stats.freeStorageSize,
                  stats.totalReuse != null ? stats.totalReuse : stats.reuse
               )
               + td(fmtCompaction(stats.compaction), compactionRank(stats.compaction), actClass(stats.compaction))
               + td(fmtCompaction(stats.idxCompaction), compactionRank(stats.idxCompaction), actClass(stats.idxCompaction))
               + td(node.error || '', node.error || '', node.error ? 'err name' : 'name', '', node.error || '')
               + '</tr>';
         }).join('');
         const consumption = topo.consumption;
         if (consumption && consumption.totalSize != null) {
            const clusterLabel = clusterAdviceLabel();
            rows += '<tr class="total-row">'
               + td('', '', 'name mark-cell')
               + td('Cluster consumption (total)', 'Cluster consumption (total)', 'name ident')
               + td('', '', 'name')
               + td('', '', 'name')
               + (showShard ? td('', '', 'name') : '')
               + td('', '', 'name path')
               + bytesTd(consumption.totalSize)
               + freeTd(consumption.totalFreeStorageSize, consumption.totalReuse)
               + td(fmtCompaction(clusterLabel), compactionRank(clusterLabel), actClass(clusterLabel))
               + td(fmtCompaction(clusterLabel), compactionRank(clusterLabel), actClass(clusterLabel))
               + td('', '', 'name')
               + '</tr>';
         }
         const cols = showShard
            ? ['', 'Node', 'Role', 'Type', 'Shard', 'dbPath', 'Size on disk', 'Free / reuse', 'Compaction', 'Idx compaction', 'Error']
            : ['', 'Node', 'Role', 'Type', 'dbPath', 'Size on disk', 'Free / reuse', 'Compaction', 'Idx compaction', 'Error'];
         let html = tableHtml(head, cols, rows);
         if (consumption && consumption.totalSize != null) {
            const note = ui.clusterStorageNote || '';
            if (note) html += '<p class="hint scope-note">' + esc(note) + '</p>';
         }
         if (consumption && consumption.fsTotalSize != null && +consumption.fsTotalSize > 0) {
            const mongodN = (topo.nodes || []).filter(n => n && n.proc === 'mongod' && n.stats).length;
            const vols = consumption.fsVolumeCount;
            const fsTitle = (vols > 0 && vols !== mongodN)
               ? `Filesystem volumes (${vols} unique)`
               : 'Filesystem volumes';
            html += fsBar(
               consumption.fsUsedSize, consumption.fsTotalSize, consumption.fsFreeSize,
               fsTitle,
               'Unique volumes: same host and db.stats() capacity counted once (hostname strips :port). Dedicated storage per host is the usual case; co-located members sharing a disk collapse.'
            );
         }
         (topo.errors || []).forEach(err => {
            html += '<p class="alert">' + esc((err && (err.message || err.step)) || err) + '</p>';
         });
         return html;
      }

      function render() {
         const totals = data.totals || {};
         let html = '';
         (data.warnings || []).forEach(w => {
            const notes = {
               "freeStorageIncomplete": true,
               "freeStorageCollStatsRollup": true,
               "filteredNamespaceRollup": true,
               "catalogIncomplete": true,
               "catalogFallback": true,
               "directShardOperationsAssumed": true
            };
            const cls = notes[w && w.code] ? 'note' : 'alert';
            html += '<p class="' + cls + '">[' + esc(w.code || 'NOTE') + '] ' + esc(w.message || '') + '</p>';
         });
         const topoHtml = renderTopology();
         if (topoHtml) html += '<section class="panel">' + topoHtml + '</section>';
         const labels = payloadActionLabels();
         const nsAction = htmlRollup(labels.cols, totals.compaction, false);
         const idxAction = htmlRollup(labels.idxs, '', false);
         const totalWork = htmlIsWork(totals.compaction)
            || labels.cols.some(htmlIsWork)
            || labels.idxs.some(htmlIsWork)
            || nsAction === ''
            || idxAction === '';
         const totalAction = totalWork ? '' : htmlRollup(labels.cols.concat(labels.idxs), '', false);
         const totalRow = Object.assign({}, totals, {
            "storageSize": totals.totalSize,
            "freeStorageSize": totals.totalFreeStorageSize,
            "reuse": totals.totalReuse,
            "compaction": totalAction,
            "idxCompaction": totalAction
         });
         html += '<section class="panel">';
         const rollupCols = { "compaction": true, "idxCompaction": true };
         html += tableHtml('dbPath totals', catalogHeaders('Rollup', rollupCols),
            totalsRow(Object.assign({}, totals, {
               "compaction": nsAction,
               "idxCompaction": idxAction
            }), 'All namespaces', 'db', '', rollupCols)
            + totalsRow({
               "storageSize": totals.totalIndexSize,
               "freeStorageSize": totals.totalIndexBytesReusable,
               "reuse": totals.idxReuse,
               "compaction": idxAction
            }, 'All indexes', 'idxRollup', '', rollupCols)
            + totalsRow(totalRow, 'Total', 'total', 'total-row', rollupCols));
         if (totals.fsTotalSize != null && Number.isFinite(+totals.fsTotalSize) && +totals.fsTotalSize > 0) {
            html += fsBar(
               totals.fsUsedSize, totals.fsTotalSize, totals.fsFreeSize,
               'Filesystem volume',
               'Host disk occupancy from db.stats() fsUsedSize / fsTotalSize. Free / reuse in the table is WiredTiger reusable bytes.'
            );
         }
         html += '</section>';
         catalogs().forEach(block => { html += renderBlock(block); });
         root.innerHTML = html;
         root.querySelectorAll('table.sortable').forEach(makeSortable);
      }

      if (verbSel) {
         verbSel.value = ui.verbosity || 'full';
         verbSel.addEventListener('change', render);
      }
      render();
   }

   function htmlDocument(payload, ui) {
      const host = payload.hostname || payload.instance || '';
      const generated = (payload.generatedAt instanceof Date)
         ? payload.generatedAt.toISOString()
         : String(payload.generatedAt || '');
      const title = 'dbstats.js ' + (payload.version || '') + ' — ' + host;
      const boot = Function.prototype.toString.call(htmlReportBoot)
         .replace(/<\/script/gi, '<\\/script');
      const css = [
         ':root{--bg:#0f1419;--bg-elev:#161c24;--fg:#e7ecf1;--muted:#8b98a5;--acc:#7dce7a;--cyan:#6ec8d4;--warn:#e0c36a;--err:#e07070;--fs:#e8a04a;--fs-warm:#e07a32;--fs-hot:#e07070;--line:#243040;--th:#1a222c;--hover:#1e2833;--zebra:#131a21}',
         'html{color-scheme:dark}',
         'html,body{margin:0;padding:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}',
         'header{padding:1.05rem 1.4rem;border-bottom:1px solid var(--line);background:var(--bg-elev);display:flex;flex-wrap:wrap;gap:.85rem 1.5rem;align-items:flex-start}',
         '.brand{display:flex;align-items:baseline;gap:.5rem}',
         '.brand h1{font-size:1.28rem;margin:0;color:var(--acc);letter-spacing:.02em}',
         '.brand .ver{color:var(--muted);font-size:.85rem}',
         '.ident{display:flex;flex-wrap:wrap;gap:.5rem 1.15rem;flex:1;min-width:14rem;margin:0}',
         '.ident .chip{display:flex;flex-direction:column;gap:.12rem}',
         '.ident dt{font-size:.68rem;text-transform:uppercase;letter-spacing:.07em;color:var(--muted)}',
         '.ident dd{margin:0;font:600 .92rem/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
         '.ident dd.host{color:var(--cyan)}',
         '.controls{margin-left:auto;display:flex;gap:1rem;align-items:center}',
         'label{color:var(--muted);font-size:.9rem}',
         'select{background:var(--th);color:var(--fg);border:1px solid var(--line);padding:.28rem .45rem;border-radius:6px;font:inherit}',
         'main{padding:1.15rem 1.4rem 1.25rem}',
         'footer{padding:0 1.4rem 1.6rem}',
         '.legend{background:var(--bg-elev);border:1px solid var(--line);border-radius:10px;padding:.9rem 1rem .75rem;margin:0 0 .85rem}',
         '.legend h2{font-size:.92rem;margin:0 0 .55rem;color:var(--fg);font-weight:600}',
         '.legend dl{margin:0;display:grid;gap:.45rem}',
         '.legend .row{display:grid;grid-template-columns:7.2rem 1fr;gap:.65rem;align-items:start}',
         '.legend dt{margin:0;font:600 .85rem/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
         '.legend dd{margin:0;color:var(--muted);font-size:.88rem;line-height:1.4}',
         '.hint{color:var(--muted);font-size:.8rem;margin:0}',
         '.scope-note{margin:.2rem 0 .85rem;line-height:1.4}',
         '.panel{background:var(--bg-elev);border:1px solid var(--line);border-radius:10px;padding:.9rem 1rem .35rem;margin:0 0 1rem}',
         '.panel h2{font-size:1.05rem;margin:0 0 .7rem;color:var(--fg);font-weight:600}',
         '.panel h2 .sub{color:var(--muted);font-weight:400;font-size:.82em;margin-left:.7rem}',
         'td.mark-cell{color:var(--acc);font-weight:700;width:1.25rem;text-align:center}',
         '.note{color:var(--warn);background:rgba(224,195,106,.08);border:1px solid rgba(224,195,106,.28);border-radius:6px;padding:.5rem .7rem;margin:0 0 .75rem}',
         '.alert{color:var(--err);background:rgba(224,112,112,.08);border:1px solid rgba(224,112,112,.35);border-radius:6px;padding:.5rem .7rem;margin:0 0 .75rem}',
         '.table-wrap{overflow-x:auto;margin:0 0 1rem;-webkit-overflow-scrolling:touch}',
         'table{border-collapse:collapse;width:max-content;max-width:none;margin:0;table-layout:auto;font:14px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}',
         'caption{text-align:left;color:var(--acc);font:600 .92rem/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;padding:.15rem 0 .45rem}',
         'th,td{border-bottom:1px solid var(--line);padding:.32rem .55rem;text-align:right;white-space:nowrap;box-sizing:border-box}',
         'th.name,td.name,th.ident,td.ident,th.path,td.path{text-align:left}',
         'th.mark,td.mark-cell,th.act,td.act{text-align:center}',
         'th.idx,td.idx{max-width:11rem;overflow:hidden;text-overflow:ellipsis}',
         'th.path,td.path{max-width:24rem;overflow:hidden;text-overflow:ellipsis}',
         'th.bytes,td.bytes{min-width:6.75rem} th.ratio,td.ratio{min-width:7rem} th.free,td.free{min-width:11.5rem;white-space:pre}',
         'th.count,td.count{min-width:4.75rem} th.act,td.act{min-width:6.75rem} th.mark,td.mark-cell{width:1.4rem;padding-left:.2rem;padding-right:.2rem}',
         'th{background:var(--th);color:var(--acc);cursor:pointer;position:sticky;top:0;z-index:2;user-select:none;font:600 .75rem/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;text-transform:uppercase;letter-spacing:.02em}',
         'table.sortable th:not(.mark)::after{content:"⇅";margin-left:.28em;font-size:.72em;color:var(--muted);opacity:.45;font-weight:400}',
         'table.sortable th.sort-asc::after{content:"▲";color:var(--acc);opacity:1}',
         'table.sortable th.sort-desc::after{content:"▼";color:var(--acc);opacity:1}',
         'tbody tr:nth-child(even) td{background:var(--zebra)}',
         'tbody tr:hover td{background:var(--hover)}',
         'tbody tr.total-row td{background:var(--th);font-weight:600;color:var(--fg)}',
         'td.path{color:var(--muted);font-size:.92em}',
         '.act.compact{color:var(--acc)} .act.rebuild{color:var(--warn)} .act.resync{color:var(--err)} .act.wait{color:var(--muted)}',
         'td.err{color:var(--err)}',
         'td.role-PRIMARY{color:var(--acc)} td.role-SECONDARY{color:var(--cyan)} td.role-ARBITER{color:var(--muted)}',
         '.fs{display:flex;flex-direction:column;gap:.4rem;margin:.2rem 0 .95rem}',
         '.fs-head{font:600 .82rem/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--fg)}',
         '.fs-track{position:relative;height:1.25rem;min-width:12rem;background:var(--line);border-radius:6px;overflow:hidden}',
         '.fs-fill{height:100%;background:var(--fs);border-radius:inherit}',
         '.fs-warm .fs-fill{background:var(--fs-warm)} .fs-hot .fs-fill{background:var(--fs-hot)}',
         '.fs-pct{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:600 .75rem/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--fg);text-shadow:0 0 4px #000,0 1px 2px #000}',
         '.fs-meta{display:flex;flex-wrap:wrap;gap:.35rem 1.15rem;font-size:.85rem}',
         '.fs-meta b{color:var(--muted);font-weight:600;margin-right:.3rem;font-size:.68rem;letter-spacing:.06em;text-transform:uppercase}',
         '.fs-note{margin:0;color:var(--muted);font-size:.8rem}',
         '@media (max-width:720px){header{flex-direction:column}.ident{flex-direction:column}.controls{margin-left:0}main,header,footer{padding-left:.85rem;padding-right:.85rem}th,td{padding:.26rem .4rem}table{font-size:13px}}'
      ].join('');
      function chip(label, value, extra) {
         if (value == null || value === '') return '';
         return '<div class="chip"><dt>' + htmlEsc(label) + '</dt><dd'
            + (extra ? ' class="' + extra + '"' : '') + '>' + htmlEsc(value) + '</dd></div>';
      }
      return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
         + '<meta name="viewport" content="width=device-width, initial-scale=1">'
         + '<title>' + htmlEsc(title) + '</title>'
         + '<style>' + css + '</style></head><body>'
         + '<header><div class="brand"><h1>dbstats.js</h1><span class="ver">v'
         + htmlEsc(payload.version || '') + '</span></div>'
         + '<dl class="ident">'
         + chip('Host', host, 'host')
         + chip('Process', payload.proc)
         + chip('Server', payload.mongod)
         + chip('dbPath', payload.dbPath)
         + chip('Catalog', payload.catalog && payload.catalog.builder)
         + chip('Generated', generated)
         + '</dl>'
         + '<div class="controls"><label>verbosity <select id="verbosity">'
         + '<option value="full">full</option>'
         + '<option value="summary">summary</option>'
         + '<option value="summaryidx">summaryIdx</option>'
         + '<option value="compactonly">compactOnly</option>'
         + '</select></label></div></header>'
         + '<main><section class="legend"><h2>Compaction helper recommendations</h2><dl>'
         + compactionLegendItems().map(item => {
            const cls = (item.key === 'compact' || item.key === 'rebuild'
               || item.key === 'resync' || item.key === 'wait')
               ? (' class="act ' + item.key + '"') : '';
            return '<div class="row"><dt' + cls + '>' + htmlEsc(item.key) + '</dt><dd>'
               + htmlEsc(item.text) + '</dd></div>';
         }).join('')
         + '</dl></section><div id="report"></div></main>'
         + '<footer><p class="hint">Click a column header to sort. Verbosity filters this page.</p></footer>'
         + '<script>window.__DBSTATS=' + jsonForScript({ "payload": payload, "ui": ui }) + ';</script>'
         + '<script>(' + boot + ')();</script>'
         + '</body></html>';
   }

   function htmlOut(dbStats = {}) {
      /*
       *  HTML from the JSON contract (embed + click-to-sort).
       *  Verbosity / topology expanded / limit top-N filter that payload in the page.
       *  Size columns click-sort by bytes (IEC units); Free / reuse uses free bytes.
       *  Colour is the inline stylesheet (not an option; later a pluggable CSS).
       *  stdout.write so mdblib console.log colour tags cannot rewrite the document.
       */
      const payload = toJsonContract(dbStats);
      const ui = {
         "verbosity": outputVerbosity(),
         "topologyExpanded": topologyDepthExpanded(),
         "clusterStorageNote": clusterStorageScopeNote(),
         "limit": {
            "n": limitN(),
            "dataSize": limitFloor('dataSize'),
            "storageSize": limitFloor('storageSize'),
            "freeStorageSize": limitFloor('freeStorageSize'),
            "reuse": limitFloor('reuse'),
            "compression": limitFloor('compression'),
            "objects": limitFloor('objects')
         },
         "sort": {
            "db": htmlSortSpec('db'),
            "ns": htmlSortSpec('namespace')
         }
      };
      process.stdout.write(htmlDocument(payload, ui) + '\n');
      return payload;
   }

   function htmlSortSpec(type) {
      const spec = printerSortSpec(type);
      if (!spec) return null;
      const aliases = {
         "namespace": 'ns',
         "idxStorageSize": 'totalIndexSize',
         "idxFreeStorageSize": 'totalIndexBytesReusable',
         "idxReuse": 'idxReuse',
         "idxDataSize": 'idxDataSize'
      };
      return { "key": aliases[spec.key] || spec.key, "dir": spec.dir };
   }

   const __dbstatsContract = await main();
   // mongosh load() awaits the file and returns true. Callers read this.
   __dbstatsLastContract = __dbstatsContract;
   return __dbstatsContract;
})();

// EOF
