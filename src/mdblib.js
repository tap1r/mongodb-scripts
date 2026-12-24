// SPDX-License-Identifier: MIT
/*
 *  Name: "mdblib.js"
 *  Version: "2.13.0"
 *  Description: mongosh shell helper library
 *  Disclaimer: https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md
 *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
 *  Guide: https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/mongosh-scripting-guide.md
 *  Roadmap: https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/ROADMAP.md (required context)
 *
 *  Dual-shell snapshot: legacy/mongo-shell (tag legacy-mongo-shell, v0.15.10).
 *  This file is mongosh-only. TopologySnapshot.fromSession() lists cluster
 *  identity; materializeNodes({ depth }) gathers remotes via child Mongo()
 *  (no load of discovery.js). resolveOptions overlays JSONC then --eval.
 *  2.13.0: $collStats, $listCatalog, and $listClusterCatalog open
 *  with driver aggregate(). The caller's read preference stays.
 *  promoteLongs stays false. A miss uses shell aggregate().
 *  drainAggCursor still drains the cursor.
 *  2.12.5: driverMongoClient reads __serviceProvider, then
 *  _serviceProvider, then getRawClient(), then the mongoClient field.
 *  A miss returns null. driverCommand uses shell runCommand, which
 *  does not overlap. rtt.js, niceDeleteMany.js, and ctxDemo.js call
 *  that helper.
 *  2.12.4: fetchSessionSnapshot fills a child snapshot from driver
 *  commands. hostInfo, buildInfo, getParameter, and getCmdLineOpts
 *  run together. A mongod hello skips listShards. init reads the
 *  cache, including storageDbPath. Shell sessionSnapshot(),
 *  hostInfo(), and serverCmdLineOpts() stay synchronous.
 *  2.12.3: materializeNodes takes prepare and finish. Both run on
 *  the one child session. prepare runs before the gather, and
 *  finish runs before close. A driver hello is stored so init
 *  does not probe again. fetchDbNames is the driver listDatabases.
 *  fetchIndexSpecs is the driver listIndexes. Shell hello(),
 *  getDBNames, and getIndexes stay synchronous.
 *  2.12.2: DbPathStats.openCollStats accepts a database as soon as its
 *  names exist. offer() adds that database. drain() waits until the
 *  queue is closed. materialize() offers every database, then drains.
 *  2.12.1: materializeNodes takes poolSize. That is the shared in-flight
 *  cap and each child's maxPoolSize. Omitted, the child pool stays 2 and
 *  there is no gate. A waiter inherits the slot from the caller that woke
 *  it. Role-grant URIs omit poolSize and stay at 2.
 *  2.12.0: materializeNodes gathers children together. Each child is
 *  mdblib.for(childDb). The walk does not assign the global db.
 *  withChildSession stays the free-helper adapter. Shell hello(),
 *  listDatabases, and getIndexes still return on the current turn.
 *  2.11.0: for(handle) also binds bsonMax, maxMessageSizeBytes, and
 *  maxWriteBatchSize. They come from that client's hello and are cached
 *  on its session slot. A missing field keeps the historic default.
 *  The bsonMax, maxMessageSizeBytes, and maxWriteBatchSize globals stay
 *  first-read shell values. 2.10.0: for(handle) also binds pid and nonce.
 *  Each is cached on that
 *  client's session slot. A denied serverStatus still stores one fallback
 *  integer for that slot. The pid and nonce globals stay first-read shell
 *  values. 2.9.0: for(handle) also binds isAtlasPlatform. No type returns that
 *  client's platform, or false when it is not Atlas. A type returns
 *  whether the platform equals that string. Free isAtlasPlatform() stays
 *  the shell session. 2.8.0: for(handle) also binds serverStatus. An omitted
 *  read preference
 *  uses that client's hello. null still skips hello and runs on the
 *  connected member. Free serverStatus() stays the shell session.
 *  2.7.0: for(handle) also binds serverCmdLineOpts. That is the command
 *  document on that client. A denied command returns parsed.storage.dbPath
 *  "unknown". Free serverCmdLineOpts() stays the shell session.
 *  2.6.0: for(handle) also binds hostInfo. hostInfo is the full document on
 *  that client. host() stays the snapshot hostname. Free hostInfo() stays
 *  the shell session. 2.5.0: for(handle) also binds listCatalog and catalog.
 *  listCatalog is
 *  $listCatalog on that client. catalog is listCatalogSnapshot on that
 *  client. Free $listCatalog() and listCatalogSnapshot() stay the shell
 *  session. A bound catalog uses that client's hello for read preference
 *  and that client's isSharded and serverVer in auto mode. 2.4.0: for(handle)
 *  also binds databases, collections, and isReplSet.
 *  databases is listDatabases on that client. collections is
 *  listCollections on that Database. Free getDBNames() and
 *  fetchCollectionInfos() stay the shell session. 2.3.0 binds stats and
 *  collStats. stats is the full $stats document. collStats is $collStats.
 *  Free $stats() and $collStats() stay the shell session. A bound call
 *  uses that client's hello for read preference and does not read the
 *  global readPref. 2.2.0 binds serverVer, serverVerString, fCV, host,
 *  and isSharded on that client's snapshot slot. Free serverVer(),
 *  fCV(), and isSharded() stay the shell session. 2.1.0 binds identity
 *  and scope on shell commands. scope is dbStats on that database and is
 *  not stored on the snapshot. 2.0.0 binds hello, name, and snapshot.
 *  Free hello() and sessionSnapshot() stay the shell session. The snapshot
 *  is a WeakMap keyed by getMongo(). Tag mdblib-1.6.0 is the last one-slot
 *  library.
 *  Overlapping topology fan-out is TABLED.
 *  renderTable paints a sectioned two-column box. tableStyle is the
 *  fuzzer HUD look. JSON takes no stylesheet.
 */

if (typeof __lib === 'undefined') (
   __lib = {
      "name": "mdblib.js",
      "version": "2.13.0"
   });

/*  Notes:
 *  - mongosh only (floor 1.10 / 2.10+)
 *  - floor mongod to v4.4. The check sets __mdblibShellIncompatible /
 *    __mdblibServerUnsupported and does not print or read a caller's options.
 *  - bsonMax, maxMessageSizeBytes, maxWriteBatchSize, pid, and nonce are
 *    first-read globals. load() does not call hello, serverStatus, or
 *    features for them. One hello() fills the BSON limits. fuzzer reads
 *    bsonMax and maxMessageSizeBytes. for(handle).bsonMax,
 *    for(handle).maxMessageSizeBytes, and for(handle).maxWriteBatchSize
 *    read that client's hello and cache on its session slot. A missing
 *    field keeps the historic default. The three globals stay first-read
 *    shell values. for(handle).pid and for(handle).nonce read that client
 *    and cache on its session slot. A denied serverStatus stores one
 *    fallback integer on that slot.
 *  - Session snapshot (first read): atlas platform, fCV, and isSharded share
 *    one hello / hostInfo / serverStatus / listShards / getParameter.
 *    hello() and serverVer() are first-read on that snapshot (helloDoc,
 *    serverVerParsed). hello(true) re-probes and updates the cache.
 *    load() does not call serverVer()/db.version(); the 4.4 floor runs on
 *    the first sessionSnapshot (ensureServerFloor). Each Mongo client has
 *    its own slot. withChildSession swaps db and starts the child slot
 *    cold; it does not copy snapshot fields. materializeNodes starts the
 *    child slot with clearSessionFor and passes mdblib.for(childDb).
 *    hello msg isdbgrid
 *    still means sharded when serverStatus is {ok:0} and listShards did not
 *    return shards. Snapshot takes serverStatus (wiredTiger:1) after hello;
 *    Atlas shared-tier (atlasVersion or *.mongodb.net host, no wiredTiger,
 *    not isdbgrid) skips hostInfo / getParameter / listShards. Auto catalog
 *    still tries $listCatalog on that tier.
 *    A proc of unknown is not cached (the next read retries). An M0/Flex
 *    getParameter denial still caches once proc is known. load() does not
 *    fill the full snapshot. db.hello() stays a live shell command.
 *  - compactionHelper(type, storageSize, freeStorageSize) has no numeric
 *    defaults. Omitted storage is not the 4 KiB display floor. Omitted or
 *    null free is unknown, not an empty free list, and returns false.
 *    Thresholds stay 20% collection / 50% index / 50% dbPath.
 *  - fCV() → serverVer() on Atlas M0/Flex is by design (getParameter FCV is
 *    restricted; Atlas is not left on a lagging FCV)
 *  - serverStatus none:true is portable on 8.0 and Atlas M0 (no throw;
 *    process/pid remain). SERVER_STATUS_OPTIONS_DEFAULTS starts as none:true
 *    and grows section:false from fat replies (pre-8.3 ignores none).
 *    serverStatus(opts, null) skips the read-preference hello and runs on
 *    the connected member. A thrown command becomes { ok: 0, error }.
 *  - AutoFactor.format: non-finite is "unknown"; negatives clamp to 0;
 *    a value below 1 byte stays on the byte scale.
 *  - $collStats is async; callers must await it (user-defined async is not
 *    rewriter-awaited). Do not await the aggregate cursor (thenable drains).
 *    The open is driver aggregate() with the caller's read preference.
 *    promoteLongs stays false. A miss uses shell aggregate().
 *    Drain via drainAggCursor / driver toArray() (native Promise) so
 *    mapPool overlaps.
 *  - $listCatalog (6.0+, collectionless admin) and $listClusterCatalog
 *    (8.0.10+, admin = cluster) list namespaces as { db, name, type }.
 *    listCatalogSnapshot selects auto|legacy|listCatalog|listClusterCatalog;
 *    on authz/failure the caller falls back to fetchCollectionInfos.
 *    $listClusterCatalog is an optional mongos fast path, never the only path.
 *    shards:true is added only when the caller will consume owners; those
 *    ids stay on the entry. The caller skips the stage when connectionStatus
 *    already lacks clusterMonitor.
 *    Name policy is systemCollectionFilter. The getAllNonSystem* /
 *    getAllSystemNamespaces stubs are gone.
 *  - statsIncomplete compares returned $collStats shards to owning shards.
 *    Expanded mongos catalog owners win; otherwise config.chunks / db primary.
 *    Not cluster-wide listShards.
 *  - parseDbStats / parseCollStats / parseIndexStats turn normalised $stats /
 *    $collStats output into DTOs. parseDbStats stores the index count as
 *    nindexes only (db.stats() names that field indexes). Collection
 *    indexes stay IndexStats[]. DatabaseStats / DbPathStats do not alias
 *    indexes to nindexes.
 *  - UUID/Binary.base64() is a method (this.toString('base64')).
 *  - CollectionStats / DatabaseStats / DbPathStats construct from those
 *    DTOs. HostNode owns connecting-host identity; DbPathStats composes it.
 *    TopologySnapshot.fromSession() lists cluster identity (kind, setName,
 *    shard ids, advertised replica members / shard seeds, config replica set)
 *    from the connecting session. Shared-tier / serverless stay one connecting
 *    node. TopologySnapshot.materializeNodes({ depth }) connects with
 *    discovery-style child mongodb:// URIs (do not load discovery.js) and
 *    runs a gather callback on each remote. depth summary|$stats vs expanded
 *    catalog+$collStats; cluster.kind selects the walk (replica/sharded keys
 *    alias depth). The walk passes mdblib.for(childDb) and gathers those
 *    children together. withChildSession remains the free-helper adapter.
 *    Do not gather mongos
 *    local.* or config (CSRS) from the router when config members are listed.
 *    There is no MetaStats façade.
 *  - Catalog identity first, stats on demand: collection.fetchStats(),
 *    database.fetchAllStats({ concurrency }), dbPath.materialize({ concurrency }).
 *    materialize uses a global $collStats in-flight cap and still calls
 *    onDatabase when each DB's collections complete (per-DB free rollup).
 *    fetchDbStats is the async $stats path (driver command() + awaitPlain)
 *    so mapPool can overlap db.stats(). Shell runCommand() is synchronous.
 *    $stats stays a sync helper. fetchCollectionInfos is the async
 *    getCollectionInfos path (driver listCollections().toArray()); the
 *    shell helper is synchronous.
 *    Cache _statsPromise per collection. Callers materialise then serialise.
 *  - Owning-shard ids live on the Map for one materialize / fetchAllStats
 *    gather. A lone $collStats does not keep them. __collStatsOnMongos
 *    stays a session cache.
 */

function isMongosh() {
   /*
    *  Evaluate the shell type
    */
   return typeof process !== 'undefined';
}

/*
 *  Options resolve (JSONC overlay)
 *  Layer: defaults → file → --eval overlay. Missing default file is not an error.
 *  Plain objects deep-merge; arrays and scalars replace. JSON has no RegExp —
 *  callers pass revive paths (dbstats filter.db / filter.collection).
 *  optionsVersion opts into a contract warning. Callers that omit it are unchanged.
 */

function isPlainObject(value) {
   return !!value && typeof value === 'object' && !Array.isArray(value)
      && !(value instanceof Date) && !(value instanceof RegExp);
}

function optionsDirOf(file) {
   const s = String(file || '');
   const slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
   if (slash < 0) return '.';
   if (slash === 0) return '/';
   return s.slice(0, slash);
}

function configSearchDirs(anchorDir) {
   const dirs = [];
   const add = (dir) => {
      if (typeof dir === 'string' && dir.length > 0 && !dirs.includes(dir))
         dirs.push(dir);
   };
   add(anchorDir);
   add('.');
   if (typeof __dirname === 'string') add(__dirname);
   if (typeof process !== 'undefined' && process.env) {
      add(process.env.MDBLIB);
      if (process.env.HOME) add(`${process.env.HOME}/.mongodb`);
   }
   return dirs;
}

function resolveConfigFile(name, anchorDir) {
   if (typeof name !== 'string' || name.length === 0) return null;
   const fsys = (typeof fs !== 'undefined') ? fs : null;
   if (!fsys || typeof fsys.existsSync !== 'function') return null;
   if (name.startsWith('/') || /^[A-Za-z]:[\\/]/.test(name))
      return fsys.existsSync(name) ? name : null;
   let found = null;
   configSearchDirs(anchorDir).some(dir => {
      const full = `${String(dir).replace(/\/$/, '')}/${name}`;
      if (!fsys.existsSync(full)) return false;
      found = full;
      return true;
   });
   return found;
}

function parseJsonc(text) {
   const source = String(text).replace(/^\uFEFF/, '');
   let stripped = '';
   let i = 0;
   const n = source.length;
   while (i < n) {
      const c = source[i];
      if (c === '"') {
         stripped += c;
         i++;
         while (i < n) {
            const s = source[i];
            stripped += s;
            i++;
            if (s === '\\') {
               if (i < n) {
                  stripped += source[i];
                  i++;
               }
               continue;
            }
            if (s === '"') break;
         }
         continue;
      }
      if (c === '/' && source[i + 1] === '/') {
         i += 2;
         while (i < n && source[i] !== '\n') i++;
         continue;
      }
      if (c === '/' && source[i + 1] === '*') {
         i += 2;
         while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
         i = Math.min(n, i + 2);
         continue;
      }
      stripped += c;
      i++;
   }
   let json = '';
   i = 0;
   const m = stripped.length;
   while (i < m) {
      const c = stripped[i];
      if (c === '"') {
         json += c;
         i++;
         while (i < m) {
            const s = stripped[i];
            json += s;
            i++;
            if (s === '\\') {
               if (i < m) {
                  json += stripped[i];
                  i++;
               }
               continue;
            }
            if (s === '"') break;
         }
         continue;
      }
      if (c === ',') {
         let j = i + 1;
         while (j < m && (stripped[j] === ' ' || stripped[j] === '\t'
            || stripped[j] === '\n' || stripped[j] === '\r'))
            j++;
         if (stripped[j] === '}' || stripped[j] === ']') {
            i++;
            continue;
         }
      }
      json += c;
      i++;
   }
   return JSON.parse(json);
}

function readJsonc(file) {
   return parseJsonc(fs.readFileSync(file, 'utf8'));
}

function deepMergeOptions(base, over) {
   if (!isPlainObject(over)) return base;
   const out = isPlainObject(base) ? { ...base } : {};
   Object.keys(over).forEach(key => {
      if (isPlainObject(over[key]) && isPlainObject(out[key]))
         out[key] = deepMergeOptions(out[key], over[key]);
      else
         out[key] = over[key];
   });
   return out;
}

function loadJsoncFile(name, { anchorDir, required = false } = {}) {
   if (typeof name !== 'string' || name.length === 0)
      return { "path": null, "value": null, "error": required ? 'path is empty' : null };
   const filePath = resolveConfigFile(name, anchorDir);
   if (!filePath)
      return { "path": required ? name : null, "value": null, "error": required ? 'not found' : null };
   try {
      const value = readJsonc(filePath);
      if (!isPlainObject(value))
         return { "path": filePath, "value": null, "error": 'must contain an object' };
      return { "path": filePath, "value": value, "error": null };
   } catch (e) {
      return { "path": filePath, "value": null, "error": (e && (e.errmsg || e.message)) || String(e) };
   }
}

function parseScriptArgv(argv) {
   /*
    *  Script-owned args after `--` so mongosh URI/TLS flags stay untouched.
    *  Recognises --config PATH and --config=PATH. mongosh 2.12 rejects
    *  unknown flags before the script runs; var optionsFile is the working
    *  explicit path.
    */
   const args = Array.isArray(argv) ? argv : [];
   const out = { "config": null, "rest": [] };
   let afterDash = false;
   for (let i = 2; i < args.length; i++) {
      const a = String(args[i]);
      if (a === '--') { afterDash = true; continue; }
      if (!afterDash) continue;
      if (a === '--config' || a === '--options-file') {
         if (i + 1 < args.length) out.config = String(args[++i]);
         continue;
      }
      if (a.startsWith('--config=')) { out.config = a.slice(9); continue; }
      if (a.startsWith('--options-file=')) { out.config = a.slice(15); continue; }
      out.rest.push(a);
   }
   return out;
}

function optionsGetPath(obj, path) {
   return String(path).split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

function optionsSetPath(obj, path, value) {
   const keys = String(path).split('.');
   let cur = obj;
   for (let i = 0; i < keys.length - 1; i++) {
      if (!isPlainObject(cur[keys[i]])) return;
      cur = cur[keys[i]];
   }
   if (isPlainObject(cur)) cur[keys[keys.length - 1]] = value;
}

function reviveRegex(value) {
   if (value == null || value === '') return value;
   if (value instanceof RegExp) return value;
   if (typeof value !== 'string') return value;
   const wrapped = value.match(/^\/([\s\S]*)\/([a-z]*)$/);
   try {
      if (wrapped) return new RegExp(wrapped[1], wrapped[2]);
      return new RegExp(value);
   } catch (_) {
      return value;
   }
}

function optionsOwn(obj, key) {
   return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function optionsJoinPath(prefix, key) {
   return prefix ? `${prefix}.${key}` : key;
}

function optionsVersionText(value) {
   if (typeof value === 'number' || typeof value === 'boolean')
      return String(value);
   if (typeof value === 'string')
      return `"${value}"`;
   return 'a non-number';
}

function optionsVersionProblem(layer, expected, label, requireVersion) {
   if (!isPlainObject(layer))
      return null;
   if (!optionsOwn(layer, 'optionsVersion')) {
      if (!requireVersion)
         return null;
      return `${label} has no optionsVersion. This script expects optionsVersion ${expected}`;
   }
   if (layer.optionsVersion !== expected)
      return `${label} optionsVersion ${optionsVersionText(layer.optionsVersion)} does not match optionsVersion ${expected}`;
   return null;
}

function optionsUnknownKeys(layer, contract, open, label, warnings) {
   const openPaths = Array.isArray(open) ? open : [];
   function walk(over, base, prefix) {
      if (!isPlainObject(over))
         return;
      Object.keys(over).forEach(key => {
         const path = optionsJoinPath(prefix, key);
         if (!isPlainObject(base) || !optionsOwn(base, key)) {
            warnings.push({
               "code": 'optionsKey',
               "message": `${label} key "${path}" is not in the options contract`
            });
            return;
         }
         if (openPaths.indexOf(path) !== -1)
            return;
         const child = over[key];
         const baseChild = base[key];
         if (Array.isArray(child) || Array.isArray(baseChild))
            return;
         if (isPlainObject(child) && isPlainObject(baseChild))
            walk(child, baseChild, path);
      });
   }
   walk(layer, contract, '');
}

function resolveOptions({
   defaults = {},
   file = null,
   optionsFile = null,
   overlay = null,
   argv = (typeof process !== 'undefined' && process.argv) || [],
   revive = {},
   aliases = {},
   optionsVersion = null,
   contract = null,
   open = null
} = {}) {
   const warnings = [];
   const flags = parseScriptArgv(argv);
   let explicit = optionsFile;
   if (explicit == null && flags.config) explicit = flags.config;
   const overlayObj = isPlainObject(overlay) ? { ...overlay } : null;
   if (explicit == null && overlayObj && typeof overlayObj.optionsFile === 'string')
      explicit = overlayObj.optionsFile;
   if (overlayObj) delete overlayObj.optionsFile;

   const required = (explicit != null && String(explicit).length > 0);
   const loaded = loadJsoncFile(required ? String(explicit) : file, { "required": required });
   if (loaded.error) {
      warnings.push({
         "code": 'optionsFile',
         "message": `Options file "${loaded.path}": ${loaded.error}`
      });
   }

   let options = deepMergeOptions(defaults, loaded.value || {});
   if (overlayObj) options = deepMergeOptions(options, overlayObj);

   Object.keys(aliases || {}).forEach(path => {
      const map = aliases[path];
      if (!map || typeof map !== 'object') return;
      const cur = optionsGetPath(options, path);
      if (typeof cur === 'string' && Object.prototype.hasOwnProperty.call(map, cur))
         optionsSetPath(options, path, map[cur]);
   });

   Object.keys(revive || {}).forEach(path => {
      if (revive[path] !== 'regex') return;
      const cur = optionsGetPath(options, path);
      const next = reviveRegex(cur);
      if (typeof cur === 'string' && !(next instanceof RegExp)) {
         warnings.push({
            "code": 'optionsRegex',
            "message": `Could not revive ${path} as a regular expression`
         });
      }
      optionsSetPath(options, path, next);
   });

   if (typeof optionsVersion === 'number' && Number.isFinite(optionsVersion)) {
      const accepted = isPlainObject(contract) ? contract : defaults;
      if (!loaded.error && isPlainObject(loaded.value)) {
         const fileLabel = `Options file "${loaded.path}"`;
         const versionMessage = optionsVersionProblem(loaded.value, optionsVersion, fileLabel, true);
         if (versionMessage)
            warnings.push({ "code": 'optionsVersion', "message": versionMessage });
         optionsUnknownKeys(loaded.value, accepted, open, fileLabel, warnings);
      }
      if (overlayObj) {
         const overlayLabel = 'Options overlay';
         const versionMessage = optionsVersionProblem(overlayObj, optionsVersion, overlayLabel, false);
         if (versionMessage)
            warnings.push({ "code": 'optionsVersion', "message": versionMessage });
         optionsUnknownKeys(overlayObj, accepted, open, overlayLabel, warnings);
      }
   }

   return {
      "ok": !loaded.error,
      options,
      warnings,
      "source": {
         "file": loaded.error ? null : loaded.path,
         "eval": !!overlayObj,
         "configArg": flags.config || null
      },
      "error": loaded.error || null
   };
}

const ansiTags = [
   { "tag": "\/", "code": 0 }, // reset
   { "tag": "bold", "code": 1 },
   { "tag": "dim", "code": 2 },
   { "tag": "italic", "code": 3 },
   { "tag": "underline", "code": 4 },
   { "tag": "blink", "code": 5 },
   { "tag": "reverse", "code": 7 },
   { "tag": "hide", "code": 8 },
   { "tag": "strike", "code": 9 },
   { "tag": "black", "code": 30 },
   { "tag": "k", "code": 30 }, // black (CMYK)
   { "tag": "red", "code": 31 },
   { "tag": "r", "code": 31 },
   { "tag": "green", "code": 32 },
   { "tag": "g", "code": 32 }, // green
   { "tag": "yellow", "code": 33 },
   { "tag": "y", "code": 33 }, // yellow (CMYK)
   { "tag": "blue", "code": 34 },
   { "tag": "b", "code": 34 }, // blue
   { "tag": "magenta", "code": 35 },
   { "tag": "m", "code": 35 }, // magenta (CMYK)
   { "tag": "cyan", "code": 36 },
   { "tag": "c", "code": 36 }, // cyan (CMYK)
   { "tag": "white", "code": 37 },
   { "tag": "e", "code": 37 }, // light grey
   { "tag": "default", "code": 39 },
   { "tag": "bg black", "code": 40 },
   { "tag": "bg red", "code": 41 },
   { "tag": "bg green", "code": 42 },
   { "tag": "bg yellow", "code": 43 },
   { "tag": "bg blue", "code": 44 },
   { "tag": "bg magenta", "code": 45 },
   { "tag": "bg cyan", "code": 46 },
   { "tag": "bg white", "code": 47 },
   { "tag": "bg default", "code": 49 },
   { "tag": "bright black", "code": 90 },
   { "tag": "K", "code": 90 }, // bold black (CMYK)
   { "tag": "bright red", "code": 91 },
   { "tag": "R", "code": 91 }, // bold red
   { "tag": "bright green", "code": 92 },
   { "tag": "G", "code": 92 }, // bold green
   { "tag": "bright yellow", "code": 93 },
   { "tag": "Y", "code": 93 }, // bold yellow (CMYK)
   { "tag": "bright blue", "code": 94 },
   { "tag": "B", "code": 94 }, // bold blue
   { "tag": "bright magenta", "code": 95 },
   { "tag": "M", "code": 95 }, // bold magenta (CMYK)
   { "tag": "bright cyan", "code": 96 },
   { "tag": "C", "code": 96 }, // bold cyan (CMYK)
   { "tag": "bright white", "code": 97 },
   { "tag": "W", "code": 97 }, // bold white
   { "tag": "bg bright black", "code": 100 },
   { "tag": "bg bright red", "code": 101 },
   { "tag": "bg bright green", "code": 102 },
   { "tag": "bg bright yellow", "code": 103 },
   { "tag": "bg bright blue", "code": 104 },
   { "tag": "bg bright magenta", "code": 105 },
   { "tag": "bg bright cyan", "code": 106 },
   { "tag": "bg bright white", "code": 107 }
];

// One scan per string. TTY expands [red]/[/] … to CSI; piped output strips tags+CSI.
// Case-sensitive lookup first so [R] (bright red) is not eaten by [r].
// Plain object lookup (tag → CSI). Case-sensitive first so [R] is not eaten by [r].
const ANSI_TAG_RE = /\[(\/|bg bright \w+|bright \w+|bg \w+|\w+)\]/gi;
const ANSI_CSI_RE = /(?:\x1b\[(?:\d*[;]?[\d]*[;]?[\d]*)m)/gi;
const ansiTagCode = {};
ansiTags.forEach(({ tag, code }) => {
   ansiTagCode[tag] = code;
   const lower = tag.toLowerCase();
   if (ansiTagCode[lower] === undefined) ansiTagCode[lower] = code;
});

function ansiTagCodeOf(tag) {
   let code = ansiTagCode[tag];
   if (code === undefined) code = ansiTagCode[tag.toLowerCase()];
   return code;
}

function applyAnsiTags(text) {
   return text.replace(ANSI_TAG_RE, (all, tag) => {
      const code = ansiTagCodeOf(tag);
      return (code === undefined) ? all : `\x1b[${code}m`;
   });
}

function stripAnsiMarkup(text) {
   // Drop known colour tags only; keep [WARN]/[ERROR]/[NOTE] labels
   return text.replace(ANSI_TAG_RE, (all, tag) => (
      ansiTagCodeOf(tag) === undefined ? all : ''
   )).replace(ANSI_CSI_RE, '');
}

/*
 *  Sectioned two-column box. A stylesheet names the chrome and the role
 *  colours. Cell values may already contain [tag] markup. JSON is not
 *  this path.
 */
const tableStyle = {
   "name": "fuzzer",
   "minValueWidth": 24,
   "rule": "dim",
   "title": ["bold", "yellow"],
   "label": "cyan",
   "glyphs": {
      "top": ["╭", "┬", "╮"],
      "mid": ["├", "┼", "┤"],
      "bottom": ["╰", "┴", "╯"],
      "bar": "│",
      "line": "─"
   },
   "roles": {
      "measure": "blue",
      "unit": "dim",
      "ok": "green",
      "warn": "yellow",
      "off": "dim",
      "error": "red",
      "name": "green"
   }
};

function paintRole(role, text, style) {
   const look = style || tableStyle;
   const tag = look.roles && look.roles[role];
   const body = text == null ? '' : String(text);
   if (!tag) return body;
   return `[${tag}]${body}[/]`;
}

function tableVisibleLength(text) {
   return stripAnsiMarkup(String(text)).length;
}

function tablePadVisible(text, width) {
   const gap = width - tableVisibleLength(text);
   return gap > 0 ? text + ' '.repeat(gap) : text;
}

function tableGlyph(style, name, fallback) {
   const glyphs = style && style.glyphs;
   const value = glyphs && glyphs[name];
   return value == null ? fallback : value;
}

function tablePaintRule(left, mid, right, title, leftSpan, rightSpan, style) {
   /*
    *  Colour tags set a new SGR code. They do not nest, so a title sits
    *  between dim segments.
    */
   const look = style || tableStyle;
   const line = tableGlyph(look, 'line', '─');
   const ruleTag = look.rule || 'dim';
   const titleTags = Array.isArray(look.title) ? look.title : ['bold', 'yellow'];
   const open = titleTags.map(tag => `[${tag}]`).join('');
   const dim = (body) => `[${ruleTag}]${body}[/]`;
   const rightBody = line.repeat(rightSpan);
   if (!title)
      return dim(`${left}${line.repeat(leftSpan)}${mid}${rightBody}${right}`);
   const stamp = `${line} ${title} `;
   if (stamp.length >= leftSpan) {
      const cut = Math.max(0, leftSpan - 2);
      return `${dim(`${left}${line} `)}${open}${title.slice(0, cut)}[/]${dim(`${mid}${rightBody}${right}`)}`;
   }
   const rest = line.repeat(leftSpan - stamp.length);
   return `${dim(`${left}${line} `)}${open}${title}[/]${dim(` ${rest}${mid}${rightBody}${right}`)}`;
}

function tablePaintRow(label, value, labelW, valueW, style) {
   const look = style || tableStyle;
   const bar = tableGlyph(look, 'bar', '│');
   const ruleTag = look.rule || 'dim';
   const labelTag = look.label || 'cyan';
   const dim = (body) => `[${ruleTag}]${body}[/]`;
   const name = label == null ? '' : String(label);
   return `${dim(bar)} ${tablePadVisible(`[${labelTag}]${name}[/]`, labelW)} ${dim(bar)} ${tablePadVisible(value, valueW)} ${dim(bar)}`;
}

function measureTable(sections, style) {
   const look = style || tableStyle;
   const minValue = Number.isFinite(+look.minValueWidth) ? +look.minValueWidth : 24;
   let labelW = 0;
   let valueW = 0;
   (sections || []).forEach(section => {
      const rows = (section && (section.rows || section[1])) || [];
      rows.forEach(([label, value]) => {
         labelW = Math.max(labelW, String(label == null ? '' : label).length);
         valueW = Math.max(valueW, tableVisibleLength(value));
      });
   });
   return { "labelW": labelW, "valueW": Math.max(valueW, minValue) };
}

function renderTable(sections, style, widths) {
   const look = style || tableStyle;
   const measured = widths || measureTable(sections, look);
   const labelW = measured.labelW;
   const valueW = measured.valueW;
   const leftSpan = labelW + 2;
   const rightSpan = valueW + 2;
   const top = tableGlyph(look, 'top', ['╭', '┬', '╮']);
   const mid = tableGlyph(look, 'mid', ['├', '┼', '┤']);
   const bottom = tableGlyph(look, 'bottom', ['╰', '┴', '╯']);
   const list = sections || [];
   list.forEach((section, i) => {
      const title = section && section.title != null ? section.title : (section && section[0]) || '';
      const rows = (section && (section.rows || section[1])) || [];
      const glyph = i === 0 ? top : mid;
      const rule = tablePaintRule(glyph[0], glyph[1], glyph[2], title, leftSpan, rightSpan, look);
      console.log((i === 0 ? '\n' : '') + rule);
      rows.forEach(([label, value]) => console.log(tablePaintRow(label, value, labelW, valueW, look)));
   });
   console.log(tablePaintRule(bottom[0], bottom[1], bottom[2], '', leftSpan, rightSpan, look));
   return { "labelW": labelW, "valueW": valueW };
}

function formatLogArgs(args, isTTY) {
   const paint = isTTY ? applyAnsiTags : stripAnsiMarkup;
   return [...args].map(arg => typeof arg === 'string' ? paint(arg) : arg);
}

(console['log'] = (function () {
   /*
    *  overloading the console.log() method
    *  - add colour markup support for TTY output
    *  - strips [tags] and CSI from non-TTY output (never expand-then-strip)
    */
   const method = () => console;
   const fn = 'log';
   const _fn = '_' + fn;
   if (method()[fn].name !== 'modifiedLog') {
      method()[_fn] = method()[fn];
   }
   function modifiedLog() {
      return method()[_fn].apply(null, formatLogArgs(arguments, process.stdout.isTTY));
   };

   return modifiedLog;
})());

(() => {
   /*
    *  Runtime floors (see Notes). Integer major.minor — 2.10 is not 2.1.
    *  Flags only. Callers print (dbstats CLI) or fold them into warnings[].
    */
   const [, maj, min] = String(version()).match(/^(\d+)\.(\d+)/) || [0, 0, 0];
   const major = +maj, minor = +min;
   if (!((major === 1 && minor >= 10) || (major === 2 && minor >= 10) || major >= 3)) {
      __mdblibShellIncompatible = version();
   }
   // Server 4.4 floor waits for sessionSnapshot / ensureServerFloor (no
   // db.version() at load). Callers print or fold __mdblibServerUnsupported.
})();

// Import crypto module for Node.js/mongosh environments
// if (typeof crypto === 'undefined' && isMongosh()) {
//    const crypto = require('crypto');
//    global.crypto = crypto;
// }

/*
 *  Global defaults
 */

/*
 *  First-read globals. load() does not call hello, serverStatus, or features.
 *  One hello() fills both BSON limits. pid and nonce run only if something
 *  reads them. A preset own-property (for example --eval var bsonMax) is kept.
 */
function limitsFromHello(doc) {
   const helloDoc = doc || {};
   return {
      "bsonMax": (helloDoc.ok && typeof helloDoc.maxBsonObjectSize === 'number')
         ? helloDoc.maxBsonObjectSize
         : 16 * Math.pow(1024, 2),
      "maxMessageSizeBytes": (helloDoc.ok && typeof helloDoc.maxMessageSizeBytes === 'number')
         ? helloDoc.maxMessageSizeBytes
         : 48 * 1000 * 1000,
      "maxWriteBatchSize": (typeof helloDoc.maxWriteBatchSize === 'undefined')
         ? 100000
         : helloDoc.maxWriteBatchSize
   };
}

function bsonLimits(handle) {
   /*
    *  BSON limits from this client's hello. No argument uses the shell
    *  client and the module cache the globals already share.
    *  A Database argument reads that client and caches on its session slot.
    *  for(handle).bsonMax, maxMessageSizeBytes, and maxWriteBatchSize
    *  close over it. A missing field keeps the historic default.
    */
   const bound = handle && typeof handle.adminCommand === 'function';
   if (!bound) {
      if (bsonLimits.cached) return bsonLimits.cached;
      bsonLimits.cached = limitsFromHello(hello());
      return bsonLimits.cached;
   }
   const slot = sessionSlot(handle);
   if (slot.bsonLimits) return slot.bsonLimits;
   slot.bsonLimits = limitsFromHello(helloOn(handle));
   return slot.bsonLimits;
}

function shellPid(handle) {
   /*
    *  Process id for this client. No argument uses the shell serverStatus.
    *  A Database argument reads that client. for(handle).pid closes over it.
    *  The value is cached on the session slot. A denied serverStatus stores
    *  one fallback integer for that slot.
    */
   const slot = sessionSlot(handle);
   if (slot.shellPid != null) return slot.shellPid;
   const bound = handle && typeof handle.adminCommand === 'function';
   const status = bound ? serverStatus({}, undefined, handle) : serverStatus();
   const n = (status && status.ok) ? +status.pid : NaN;
   slot.shellPid = Number.isFinite(n) ? n : $getRandInt(0, 99999);
   return slot.shellPid;
}

function shellNonce(handle) {
   /*
    *  Same mix as before. A missing oidMachine or a denied features command
    *  falls back to the pid so a read does not throw the shell.
    *  No argument uses the shell client and the shell pid global.
    *  A Database argument reads that client. for(handle).nonce closes over it.
    *  The value is cached on the session slot.
    */
   const slot = sessionSlot(handle);
   if (slot.shellNonce != null) return slot.shellNonce;
   const bound = handle && typeof handle.adminCommand === 'function';
   const target = databaseOf(handle);
   let machine = '';
   try {
      const features = target.adminCommand({ "features": 1 });
      if (features && features.oidMachine != null) machine = String(features.oidMachine);
   } catch (_) {
      machine = '';
   }
   const n = bound ? shellPid(handle) : pid;
   slot.shellNonce = (+(machine + String(n))).toString(16).substring(0, 10);
   return slot.shellNonce;
}

function installLazyGlobal(name, read) {
   const holder = (typeof globalThis !== 'undefined') ? globalThis : this;
   if (Object.prototype.hasOwnProperty.call(holder, name)) return;
   let ready = false;
   let cached;
   Object.defineProperty(holder, name, {
      configurable: true,
      enumerable: true,
      get() {
         if (!ready) {
            cached = read();
            ready = true;
         }
         return cached;
      }
   });
}

installLazyGlobal('bsonMax', () => bsonLimits().bsonMax);
installLazyGlobal('maxMessageSizeBytes', () => bsonLimits().maxMessageSizeBytes);
installLazyGlobal('maxWriteBatchSize', () => bsonLimits().maxWriteBatchSize);
installLazyGlobal('pid', shellPid);
installLazyGlobal('nonce', shellNonce);

/*
 *  idiomas is assigned by fuzzer-lib.js.
 */

/*
 *  Helper classes
 */

const SCALE_METRICS = [ // array ordered by scale factor
   { "unit": "bytes", "symbol": "B", "factor": 1, "precision": 0, "pctPoint": 2 },
   { "unit": "kibibytes", "symbol": "KiB", "factor": 1024, "precision": 2, "pctPoint": 1 },
   { "unit": "mebibytes", "symbol": "MiB", "factor": Math.pow(1024, 2), "precision": 2, "pctPoint": 1 },
   { "unit": "gibibytes", "symbol": "GiB", "factor": Math.pow(1024, 3), "precision": 2, "pctPoint": 1 },
   { "unit": "tebibytes", "symbol": "TiB", "factor": Math.pow(1024, 4), "precision": 2, "pctPoint": 1 },
   { "unit": "pebibytes", "symbol": "PiB", "factor": Math.pow(1024, 5), "precision": 2, "pctPoint": 1 },
   { "unit": "exbibytes", "symbol": "EiB", "factor": Math.pow(1024, 6), "precision": 2, "pctPoint": 1 }
];

class AutoFactor {
   /*
    *  Determine scale factor automatically.
    *  format() is the display path: non-finite is "unknown", negatives
    *  clamp to 0, and a value below 1 byte stays on the byte scale
    *  (log2 of (0, 1) is negative and used to index off the table).
    *  value() still rejects a non-finite or negative assignment.
    */
   constructor() {
      this.number = 0;
   }
   scale(number = this.number) {
      if (!(number >= 1)) return 0;
      return Math.min(Math.floor(Math.log2(number) / 10), SCALE_METRICS.length - 1);
   }
   factor(number = this.number) {
      return Math.pow(1024, this.scale(number));
   }
   metric(number = this.number) {
      return SCALE_METRICS[this.scale(number)];
   }
   format(number = this.number) {
      const n = Number(number);
      if (!Number.isFinite(n)) return 'unknown';
      const value = Math.max(0, n);
      this.number = value;
      const metric = this.metric(value);
      return `${+(value / metric.factor).toFixed(metric.precision)} ${metric.symbol}`;
   }
   value(number) {
      const n = Number(number);
      if (Number.isFinite(n) && n >= 0) {
         this.number = n;
      } else {
         throw new Error(`Invalid scalar value or number type for AutoFactor: ${number}`);
      }
      return this.number;
   }
   get metrics() {
      return SCALE_METRICS;
   }
}

function toStatsNumber(value, fallback = 0) {
   if (value == null || value === '') return fallback;
   if (typeof value === 'object' && typeof value.toNumber === 'function') value = value.toNumber();
   const n = +value;
   return Number.isFinite(n) ? n : fallback;
}

function toNullableBytes(value) {
   if (value == null || value === '') return null;
   if (typeof value === 'object' && typeof value.toNumber === 'function') value = value.toNumber();
   const n = +value;
   return Number.isFinite(n) ? n : null;
}

function isNumericCount(value) {
   if (typeof value === 'number') return Number.isFinite(value);
   if (typeof value === 'object' && value !== null && typeof value.toNumber === 'function') {
      return Number.isFinite(value.toNumber());
   }
   return false;
}

function isShardCountArray(value) {
   /*
    *  Per-shard numeric counts. Empty [] stays an array — never coerce via
    *  == 0 ([] == 0 is true in JS and used to collapse sharded empty to a scalar).
    */
   return Array.isArray(value) && value.every(v => v == null || isNumericCount(v));
}

function parseCount(value, fallback = 0) {
   if (isShardCountArray(value)) return value.map(v => toStatsNumber(v, 0));
   if (isNumericCount(value)) return toStatsNumber(value, fallback);
   return fallback;
}

function parseNamespaceCount(primary, secondary, fallback = 0) {
   if (primary !== -1 && (isShardCountArray(primary) || isNumericCount(primary))) {
      return parseCount(primary, fallback);
   }
   if (secondary !== -1 && (isShardCountArray(secondary) || isNumericCount(secondary))) {
      return parseCount(secondary, fallback);
   }
   return fallback;
}

function parseIndexStats(raw = {}) {
   /*
    *  $collStats merged index row → IndexStatsDTO.
    */
   const src = raw || {};
   return {
      "name": src.name != null ? String(src.name) : '',
      "storageSize": toStatsNumber(src.storageSize, 0),
      "freeStorageSize": toNullableBytes(src.freeStorageSize),
      "freeStorageComplete": src.freeStorageComplete !== false
   };
}

function parseCollStats(raw = {}) {
   /*
    *  Normalised $collStats document → CollStatsDTO.
    *  indexes is always IndexStatsDTO[]; nindexes is the counter (shard sum).
    */
   const src = raw || {};
   const indexes = Array.isArray(src.indexes) ? src.indexes.filter(Boolean).map(parseIndexStats) : [];
   const nindexes = (src.nindexes !== undefined && src.nindexes !== -1)
      ? toStatsNumber(src.nindexes, indexes.length)
      : indexes.length;
   const internalPageSize = src.internalPageSize;
   return {
      "name": src.name != null ? String(src.name) : '',
      "dataSize": toStatsNumber(src.dataSize, 0),
      "storageSize": toStatsNumber(src.storageSize, 0),
      "freeStorageSize": toNullableBytes(src.freeStorageSize),
      "objects": toStatsNumber(src.objects, 0),
      "orphans": toStatsNumber(src.orphans, 0),
      "compressor": src.compressor != null ? src.compressor : 'none',
      "internalPageSize": internalPageSize,
      "allocUnit": (typeof internalPageSize === 'number' && internalPageSize > 0)
         ? internalPageSize
         : WIREDTIGER_MIN_ALLOC_SIZE,
      "indexes": indexes,
      "nindexes": nindexes,
      "totalIndexSize": toStatsNumber(src.totalIndexSize, 0),
      "totalIndexBytesReusable": toNullableBytes(src.totalIndexBytesReusable),
      "freeStorageComplete": src.freeStorageComplete !== false,
      "totalIndexBytesReusableComplete": src.totalIndexBytesReusableComplete !== false,
      "statsIncomplete": src.statsIncomplete === true,
      "statsError": src.statsError || null
   };
}

function parseDbStats(raw = {}) {
   /*
    *  Normalised $stats document → DbStatsDTO.
    *  ncollections / nviews / nindexes / namespaces are counts (scalar or
    *  per-shard array). db.stats() names the index count indexes; that
    *  feeds nindexes only. Catalog lists start empty on the entity
    *  (collections / views); collection.indexes is IndexStats[].
    */
   const src = raw || {};
   const nindexes = parseNamespaceCount(
      (src.nindexes !== undefined && src.nindexes !== -1) ? src.nindexes : undefined,
      src.indexes,
      0
   );
   return {
      "name": src.name != null ? String(src.name) : '',
      "dataSize": toStatsNumber(src.dataSize, 0),
      "storageSize": toStatsNumber(src.storageSize, 0),
      "freeStorageSize": toNullableBytes(src.freeStorageSize),
      "objects": toStatsNumber(src.objects, 0),
      "orphans": toStatsNumber(src.orphans, 0),
      "ncollections": parseNamespaceCount(src.collections, src.ncollections, 0),
      "nviews": parseNamespaceCount(src.views, src.nviews, 0),
      "namespaces": parseNamespaceCount(src.namespaces, undefined, 0),
      "nindexes": nindexes,
      "totalIndexSize": toStatsNumber(src.indexSize, toStatsNumber(src.totalIndexSize, 0)),
      "totalIndexBytesReusable": toNullableBytes(
         src.totalIndexBytesReusable != null ? src.totalIndexBytesReusable : src.indexFreeStorageSize
      ),
      "fsUsedSize": toNullableBytes(src.fsUsedSize),
      "fsTotalSize": toNullableBytes(src.fsTotalSize),
      "statsError": src.statsError || null,
      "unauthorized": src.unauthorized === true
   };
}

function parseViewRef(raw = {}) {
   const src = raw || {};
   return {
      "name": src.name != null ? String(src.name) : '',
      "type": src.type != null ? src.type : 'view'
   };
}

class StorageMetrics {
   /*
    *  Shared storage fields and compression ratio.
    *  freeStorageSize null = unknown; 0 = empty free list; storageSize 0 is measured.
    */
   constructor({
      dataSize = 0, storageSize = 0, freeStorageSize = null,
      objects = 0, orphans = 0,
      totalIndexSize = 0, totalIndexBytesReusable = null
   } = {}) {
      this.dataSize = dataSize;
      this.storageSize = storageSize;
      this.freeStorageSize = freeStorageSize;
      this.objects = objects;
      this.orphans = orphans;
      this.totalIndexSize = totalIndexSize;
      this.totalIndexBytesReusable = totalIndexBytesReusable;
   }
   get compression() {
      if (this.freeStorageSize == null || Number.isNaN(+this.freeStorageSize)) return NaN;
      const denom = +this.storageSize - +this.freeStorageSize;
      if (!(denom > 0)) return NaN;
      return this.dataSize / denom;
   }
}

class IndexStats {
   constructor(dto = {}) {
      const src = parseIndexStats(dto);
      this.name = src.name;
      this.storageSize = src.storageSize;
      this.freeStorageSize = src.freeStorageSize;
      this.freeStorageComplete = src.freeStorageComplete;
   }
}

class ViewRef {
   constructor(dto = {}) {
      const src = parseViewRef(dto);
      this.name = src.name;
      this.type = src.type;
   }
}

class CollectionStats extends StorageMetrics {
   /*
    *  Catalog identity first (name, type, dbName). Storage fields stay at
    *  constructor defaults until fetchStats / applyCollStats. type is kept
    *  so listedCollectionCount can tell a viewful timeseries name from a
    *  collection. FCV 9.0 counts that name toward ncollections.
    */
   constructor(dto = {}) {
      super(dto);
      this.name = dto.name || '';
      this.dbName = dto.dbName || '';
      this.type = dto.type != null && dto.type !== '' ? dto.type : 'collection';
      this.compressor = dto.compressor != null ? dto.compressor : 'none';
      this.internalPageSize = dto.internalPageSize;
      this.allocUnit = (typeof dto.allocUnit === 'number' && dto.allocUnit > 0)
         ? dto.allocUnit
         : ((typeof dto.internalPageSize === 'number' && dto.internalPageSize > 0)
            ? dto.internalPageSize
            : WIREDTIGER_MIN_ALLOC_SIZE);
      this.indexes = Array.isArray(dto.indexes)
         ? dto.indexes.map(idx => (idx instanceof IndexStats) ? idx : new IndexStats(idx))
         : [];
      this.nindexes = dto.nindexes != null ? dto.nindexes : this.indexes.length;
      this.freeStorageComplete = dto.freeStorageComplete !== false;
      this.totalIndexBytesReusableComplete = dto.totalIndexBytesReusableComplete !== false;
      this.statsIncomplete = dto.statsIncomplete === true;
      this.statsError = dto.statsError || null;
      this.statsLoaded = dto.statsLoaded === true;
      Object.defineProperty(this, '_statsPromise', {
         "value": null,
         "writable": true,
         "enumerable": false,
         "configurable": true
      });
   }
   static catalogEntry({ name = '', type = 'collection', dbName = '', shards = null } = {}) {
      const collection = new CollectionStats({
         "name": name || '',
         "type": type != null && type !== '' ? type : 'collection',
         "dbName": dbName || '',
         "statsLoaded": false
      });
      if (Array.isArray(shards) && shards.length) {
         Object.defineProperty(collection, 'catalogShards', {
            "value": shards.filter(id => typeof id === 'string' && id.length),
            "enumerable": false
         });
      }
      return collection;
   }
   static from(raw, nameFallback = '') {
      const dto = parseCollStats(raw || {});
      if (nameFallback && !dto.name) dto.name = nameFallback;
      const collection = new CollectionStats(dto);
      collection.statsLoaded = true;
      return collection;
   }
   applyCollStats(raw, nameFallback = '') {
      const dto = parseCollStats(raw || {});
      this.dataSize = dto.dataSize;
      this.storageSize = dto.storageSize;
      this.freeStorageSize = dto.freeStorageSize;
      this.objects = dto.objects;
      this.orphans = dto.orphans;
      this.totalIndexSize = dto.totalIndexSize;
      this.totalIndexBytesReusable = dto.totalIndexBytesReusable;
      this.name = dto.name || nameFallback || this.name;
      this.compressor = dto.compressor != null ? dto.compressor : 'none';
      this.internalPageSize = dto.internalPageSize;
      this.allocUnit = (typeof dto.allocUnit === 'number' && dto.allocUnit > 0)
         ? dto.allocUnit
         : ((typeof dto.internalPageSize === 'number' && dto.internalPageSize > 0)
            ? dto.internalPageSize
            : WIREDTIGER_MIN_ALLOC_SIZE);
      this.indexes = Array.isArray(dto.indexes)
         ? dto.indexes.map(idx => (idx instanceof IndexStats) ? idx : new IndexStats(idx))
         : [];
      this.nindexes = dto.nindexes != null ? dto.nindexes : this.indexes.length;
      this.freeStorageComplete = dto.freeStorageComplete !== false;
      this.totalIndexBytesReusableComplete = dto.totalIndexBytesReusableComplete !== false;
      this.statsIncomplete = dto.statsIncomplete === true;
      this.statsError = dto.statsError || null;
      this.statsLoaded = true;
      return this;
   }
   fetchStats(dbName, owningShardCache, handle) {
      if (this.statsLoaded) return Promise.resolve(this);
      if (this._statsPromise) return this._statsPromise;
      const collName = this.name;
      if (dbName) this.dbName = dbName;
      const nsDb = this.dbName
         || ((typeof db !== 'undefined' && db && typeof db.getName === 'function')
            ? db.getName()
            : '');
      if (owningShardCache instanceof Map && Array.isArray(this.catalogShards) && this.catalogShards.length) {
         const ns = `${nsDb}.${collName}`;
         if (!owningShardCache.has(ns)) owningShardCache.set(ns, this.catalogShards.slice());
      }
      this._statsPromise = (async () => {
         try {
            const raw = await $collStats(nsDb, collName, owningShardCache, handle) || { "name": collName };
            this.applyCollStats(raw, collName);
         } catch (_) {
            this.applyCollStats({ "name": `${collName} (unavailable)` }, collName);
         }
         return this;
      })();
      return this._statsPromise;
   }
}

class DatabaseStats extends StorageMetrics {
   constructor(dto = {}) {
      super(dto);
      this.name = dto.name || '';
      this.collections = Array.isArray(dto.collections) ? dto.collections : [];
      this.views = Array.isArray(dto.views) ? dto.views : [];
      this.ncollections = dto.ncollections != null ? dto.ncollections : 0;
      this.nviews = dto.nviews != null ? dto.nviews : 0;
      this.namespaces = dto.namespaces != null ? dto.namespaces : 0;
      this.nindexes = dto.nindexes != null ? dto.nindexes : 0;
      this.shards = Array.isArray(dto.shards) ? dto.shards : [];
      this.fsUsedSize = dto.fsUsedSize != null ? dto.fsUsedSize : null;
      this.fsTotalSize = dto.fsTotalSize != null ? dto.fsTotalSize : null;
      this.statsError = dto.statsError || null;
      this.unauthorized = dto.unauthorized === true;
   }
   static from(raw, extra = {}) {
      const database = new DatabaseStats(parseDbStats(raw || {}));
      if (Array.isArray(extra.shards)) database.shards = extra.shards;
      return database;
   }
   applyDbStats(raw) {
      /*
       *  Merge $stats onto this DB. Leaves collections/views in place so
       *  catalog listing can overlap the stats fetch.
       */
      const dto = parseDbStats(raw || {});
      if (dto.name) this.name = dto.name;
      this.dataSize = dto.dataSize;
      this.storageSize = dto.storageSize;
      this.freeStorageSize = dto.freeStorageSize;
      this.objects = dto.objects;
      this.orphans = dto.orphans;
      this.ncollections = dto.ncollections;
      this.nviews = dto.nviews;
      this.namespaces = dto.namespaces;
      this.nindexes = dto.nindexes;
      this.totalIndexSize = dto.totalIndexSize;
      this.totalIndexBytesReusable = dto.totalIndexBytesReusable;
      this.fsUsedSize = dto.fsUsedSize != null ? dto.fsUsedSize : null;
      this.fsTotalSize = dto.fsTotalSize != null ? dto.fsTotalSize : null;
      this.statsError = dto.statsError || null;
      this.unauthorized = dto.unauthorized === true;
      return this;
   }
   catalogTargets() {
      const dbName = this.name;
      this.collections = (this.collections || []).map(entry => {
         if (entry instanceof CollectionStats) {
            if (!entry.dbName) entry.dbName = dbName;
            return entry;
         }
         const shards = (entry && Array.isArray(entry.catalogShards))
            ? entry.catalogShards
            : (entry && entry.shards);
         return CollectionStats.catalogEntry({
            "name": entry && entry.name,
            "type": entry && entry.type,
            "dbName": dbName,
            "shards": shards
         });
      });
      return this.collections.filter(c => c && c.name && c.type !== 'view');
   }
   async fetchAllStats({ concurrency, onProgress, owningShardCache, handle } = {}) {
      /*
       *  Bounded $collStats pool for this DB. Views stay nameOnly.
       *  Wraps plain {name,type} catalog rows as CollectionStats shells.
       *  owningShardCache is the gather Map (materialize passes one for the
       *  whole walk). A direct call gets a Map that dies with this call.
       *  handle is the Database. Omitted, $collStats uses the shell client.
       */
      const dbName = this.name;
      const shardCache = (owningShardCache instanceof Map) ? owningShardCache : new Map();
      const targets = this.catalogTargets();
      const pool = (Number.isFinite(+concurrency) && +concurrency > 0)
         ? Math.floor(+concurrency)
         : 8;
      if (targets.length) {
         await mapPool(targets, pool, coll => coll.fetchStats(dbName, shardCache, handle), onProgress);
      }
      return this;
   }
}

const CHILD_CONNECT_TIMEOUT_MS = 5000;

function parseReplSetHosts(hostString) {
   const { setName = null, seedList = null } = /^(?<setName>[^/]+)\/(?<seedList>.+)$/.exec(hostString)?.groups || {};
   if (!setName || !seedList) throw new Error(`Invalid replSet connection string: ${hostString}`);
   return { setName, seedList };
}

function replicaSeedHosts(host) {
   const s = String(host || '');
   if (!s) return [];
   if (s.includes('/')) {
      try {
         return parseReplSetHosts(s).seedList.split(',').map(x => x.trim()).filter(Boolean);
      } catch (_) {
         return [s];
      }
   }
   return [s];
}

function discoverConfigConnectionString(errors = []) {
   /*
    *  mongos / shard-advertised config replica set seed (setName/host,host).
    *  getShardMap first; getCmdLineOpts sharding.configDB fallback.
    *  Do not load discovery.js. Do not query config.mongos.
    */
   const attempts = [];
   const trySpec = (step, read) => {
      try {
         const spec = read();
         if (typeof spec === 'string' && spec.trim()) return spec.trim();
      } catch (e) {
         attempts.push({
            "step": step,
            "message": (e && (e.errmsg || e.message)) || String(e)
         });
      }
      return null;
   };
   const spec = trySpec('getShardMap', () => {
      const map = db.adminCommand({ "getShardMap": 1 });
      return (map && map.map && map.map.config)
         || (map && map.connStrings && map.connStrings.config);
   }) || trySpec('configDB', () => {
      const opts = db.adminCommand({ "getCmdLineOpts": 1 });
      return opts && opts.parsed && opts.parsed.sharding && opts.parsed.sharding.configDB;
   });
   if (!spec) {
      errors.push(attempts.length
         ? attempts[attempts.length - 1]
         : { "step": "configReplSet", "message": "config replica set not advertised" });
   }
   return spec || null;
}

function decomposeParentUri(rawUri) {
   /*
    *  Parent session URI → parts for rebuilding legacy mongodb:// child URIs.
    *  Public Mongo.getURI(); mongosh _uri is private and can lag.
    *  WHATWG URL rejects comma-separated hosts: parse userinfo/query via the
    *  first host. Do not log the URI.
    */
   if (rawUri == null || rawUri === '') {
      rawUri = db.getMongo().getURI();
   }
   if (!rawUri || typeof rawUri !== 'string') {
      throw new Error('decomposeParentUri: missing parent URI');
   }
   const isSrv = /^mongodb\+srv:/i.test(rawUri);
   const parseable = rawUri.replace(/^mongodb\+srv:/i, 'mongodb:');
   const withoutScheme = parseable.replace(/^mongodb:\/\//i, '');
   const authEnd = withoutScheme.search(/[/?]/);
   const authority = authEnd >= 0 ? withoutScheme.slice(0, authEnd) : withoutScheme;
   const at = authority.lastIndexOf('@');
   const hosts = at >= 0 ? authority.slice(at + 1) : authority;
   const userinfo = at >= 0 ? authority.slice(0, at + 1) : '';
   const rest = authEnd >= 0 ? withoutScheme.slice(authEnd) : '/';
   const firstHost = (hosts.split(',')[0] || '').trim() || 'localhost';
   let url;
   try {
      url = new URL(`mongodb://${userinfo}${firstHost}${rest || '/'}`);
   } catch (e) {
      throw new Error(`decomposeParentUri: cannot parse parent URI (${e.message})`);
   }
   const searchParams = new URLSearchParams(url.searchParams);
   searchParams.delete('srvMaxHosts');
   searchParams.delete('srvServiceName');
   searchParams.delete('srvQueryTimeoutMS');
   return {
      "isSrv": isSrv,
      "username": url.username || '',
      "password": url.password || '',
      "pathname": url.pathname && url.pathname.length ? url.pathname : '/',
      "searchParams": searchParams,
      "hosts": hosts || url.host || ''
   };
}

function formatLegacyMongoUri({ username = '', password = '', hosts, pathname = '/', searchParams } = {}) {
   /*
    *  Always mongodb://. Re-encode userinfo: URL() may return decoded or
    *  already-percent-encoded username/password depending on Node.
    */
   if (!hosts) throw new Error('formatLegacyMongoUri: hosts required');
   const encodePart = (value) => {
      let decoded = String(value);
      try { decoded = decodeURIComponent(decoded); } catch (_) { /* keep raw */ }
      return encodeURIComponent(decoded);
   };
   let auth = '';
   if (username) {
      auth = encodePart(username);
      if (password !== '' && password != null) auth += `:${encodePart(password)}`;
      auth += '@';
   }
   const path = pathname || '/';
   const q = searchParams && searchParams.toString ? searchParams.toString() : '';
   return `mongodb://${auth}${hosts}${path}${q ? `?${q}` : ''}`;
}

function childMongoUri(host, { parent, maxPoolSize } = {}) {
   /*
    *  Child mongodb:// to one advertised member (direct) or a shard replica
    *  set (setName/seedList). SRV parent without tls/ssl forces tls.
    *  Drop loadBalanced. Do not log the URI. No socketTimeoutMS — $collStats
    *  on the child can run longer than connect.
    */
   const parts = parent || decomposeParentUri();
   const params = new URLSearchParams(parts.searchParams);
   params.delete('tags');
   params.delete('readPreferenceTags');
   params.delete('maxStalenessSeconds');
   params.delete('minPoolSize');
   params.delete('readPreference');
   params.delete('loadBalanced');
   const pool = Math.max(1, Math.floor(+maxPoolSize) || 2);
   params.set('maxPoolSize', String(pool));
   params.set('serverSelectionTimeoutMS', String(CHILD_CONNECT_TIMEOUT_MS));
   params.set('connectTimeoutMS', String(CHILD_CONNECT_TIMEOUT_MS));
   if (parts.isSrv && !params.has('tls') && !params.has('ssl')) {
      params.set('tls', 'true');
   }
   const spec = String(host || '');
   let hosts;
   if (spec.includes('/')) {
      const { setName, seedList } = parseReplSetHosts(spec);
      params.set('replicaSet', setName);
      params.set('directConnection', 'false');
      params.set('readPreference', 'primaryPreferred');
      hosts = seedList;
   } else {
      params.delete('replicaSet');
      params.set('directConnection', 'true');
      params.set('readPreference', 'primaryPreferred');
      hosts = spec;
   }
   if (!hosts) throw new Error('child host is empty');
   params.sort();
   return formatLegacyMongoUri({
      "username": parts.username,
      "password": parts.password,
      "hosts": hosts,
      "pathname": parts.pathname,
      "searchParams": params
   });
}

function openChildMongo(uri) {
   if (typeof Mongo === 'function') return new Mongo(uri);
   const handle = connect(uri);
   return (handle && typeof handle.getMongo === 'function') ? handle.getMongo() : handle;
}

function closeChildMongo(mongo) {
   try {
      if (mongo && typeof mongo.close === 'function') mongo.close();
   } catch (_) { /* already closed */ }
}

async function withChildSession(mongo, fn) {
   /*
    *  Serial adapter. Free helpers follow the global db. The snapshot for
    *  each Mongo client stays in the WeakMap, so this swap does not copy
    *  snapshot fields. The child entry starts cold. __collStatsOnMongos is
    *  still one global and is restored with db. discovery.js still uses
    *  this. materializeNodes passes mdblib.for(childDb) and does not
    *  assign db. mdblib.for(handle) binds hello, name, snapshot, identity, scope,
    *  serverVer, fCV, host, hostInfo, serverCmdLineOpts, serverStatus,
    *  isAtlasPlatform, pid, nonce, bsonMax, maxMessageSizeBytes,
    *  maxWriteBatchSize, stats, collStats,
    *  databases, collections, listCatalog, and catalog for this Database.
    */
   const parentDb = db;
   const parentCollStats = __collStatsOnMongos;
   const childDb = mongo.getDB(parentDb.getName());
   try {
      db = childDb;
      clearSessionFor(childDb);
      __collStatsOnMongos = undefined;
      return await fn();
   } finally {
      db = parentDb;
      __collStatsOnMongos = parentCollStats;
   }
}

class HostNode {
   /*
    *  Host identity. init() / discover() fill a session (connecting by
    *  default). Remote members are constructor fields until
    *  TopologySnapshot.materializeNodes() connects.
    */
   constructor({
      instance, hostname, proc, dbPath, shards = [], role, connecting,
      stats = null, configsvr = false
   } = {}) {
      this.instance = instance;
      this.hostname = hostname;
      this.proc = proc;
      this.dbPath = dbPath;
      this.shards = Array.isArray(shards) ? shards : [];
      this.role = role;
      this.connecting = connecting === true;
      this.stats = stats || null;
      this.configsvr = configsvr === true;
      this.error = null;
   }
   init({ connecting = true, preserveInstance = false, handle } = {}) {
      const bound = handle && typeof handle.adminCommand === 'function';
      const client = bound ? handle : db;
      const advertised = this.instance;
      const snap = bound ? sessionSnapshot(handle) : sessionSnapshot();
      const helloDoc = snap.helloDoc || (bound ? helloOn(handle) : hello());
      this.instance = (snap.atlasPlatform === 'serverless') ? 'serverless'
         : (snap.sharded) ? 'sharded'
            : helloDoc.me;
      if (preserveInstance && advertised != null) this.instance = advertised;
      this.hostname = snap.hostname;
      this.proc = snap.proc;
      this.dbPath = (snap.atlasPlatform === 'serverless') ? 'serverless'
         : (snap.atlasPlatform === 'sharedTier') ? 'sharedTier'
            : (this.proc === 'mongod')
               ? (typeof snap.storageDbPath === 'string'
                  ? snap.storageDbPath
                  : (bound ? serverCmdLineOpts(handle) : serverCmdLineOpts()).parsed.storage.dbPath)
               : (this.proc === 'mongos') ? 'sharded' // dbstats relabels to cluster data (no local/metadata) when CSRS is listed
                  : 'unknown';
      if (this.proc === 'mongos') {
         this.shards = Array.isArray(snap.shardIds)
            ? snap.shardIds
            : client.adminCommand({ "listShards": 1 }).shards.map(({ _id }) => _id);
      } else if (!Array.isArray(this.shards) || this.shards.length === 0) {
         this.shards = [];
      }
      this.connecting = connecting === true;
      return this;
   }
   static discover() {
      return new HostNode().init();
   }
}

function resolveTopologyDepth({ depth, replica, sharded } = {}) {
   /*
    *  One gather depth. Cluster kind selects the walk.
    *  replica / sharded remain aliases of depth.
    */
   const vals = [depth, replica, sharded];
   for (let i = 0; i < vals.length; i++) {
      if (String(vals[i] || '').toLowerCase() === 'expanded') return 'expanded';
   }
   return 'summary';
}

class TopologySnapshot {
   /*
    *  Cluster identity from the connecting session; per-node stats via
    *  materializeNodes({ depth }) (discovery-style child Mongo(), not load()).
    *  Sharded walks listShards plus the config replica set (getShardMap /
    *  sharding.configDB). Do not gather mongos local.* or config from the
    *  router when CSRS members are listed.
    */
   constructor({
      cluster = {}, connecting = null, nodes = [], aggregate = null, errors = []
   } = {}) {
      this.cluster = (cluster && typeof cluster === 'object') ? cluster : {};
      this.connecting = (connecting instanceof HostNode) ? connecting : connecting;
      this.nodes = Array.isArray(nodes) ? nodes : [];
      this.aggregate = aggregate;
      this.errors = Array.isArray(errors) ? errors : [];
   }
   static fromSession() {
      const snap = sessionSnapshot();
      const connecting = HostNode.discover();
      const errors = [];
      let helloDoc = snap.helloDoc;
      if (!helloDoc) {
         try {
            helloDoc = hello() || {};
         } catch (e) {
            errors.push({
               "step": "hello",
               "message": (e && (e.errmsg || e.message)) || String(e)
            });
            helloDoc = {};
         }
      }
      if (connecting.proc === 'mongos') connecting.role = 'mongos';
      else if (helloDoc.isWritablePrimary) connecting.role = 'PRIMARY';
      else if (helloDoc.secondary) connecting.role = 'SECONDARY';

      const atlas = snap.atlasPlatform;
      const kind = (atlas === 'sharedTier') ? 'sharedTier'
         : (atlas === 'serverless') ? 'serverless'
            : (snap.sharded) ? 'sharded'
               : (helloDoc.setName) ? 'replSet'
                  : 'standalone';
      const cluster = {
         "kind": kind,
         "setName": helloDoc.setName || null,
         "shardIds": Array.isArray(snap.shardIds) ? snap.shardIds.slice() : [],
         "configSetName": null
      };

      const nodes = [connecting];
      const seen = new Set([connecting.instance]);
      const pushNode = node => {
         if (!node || node.instance == null || seen.has(node.instance)) return;
         seen.add(node.instance);
         nodes.push(node);
      };

      if (kind === 'sharedTier' || kind === 'serverless') {
         // One connecting node: Atlas M0/Flex advertise a replica set, but
         // compact / autoCompact cannot run on these tiers. Serverless has
         // no replica seed list.
         return new TopologySnapshot({ cluster, connecting, nodes, errors });
      }

      if (kind === 'replSet') {
         const names = [];
         if (Array.isArray(helloDoc.hosts)) names.push(...helloDoc.hosts);
         if (Array.isArray(helloDoc.passives)) names.push(...helloDoc.passives);
         const primary = helloDoc.primary;
         names.forEach(name => {
            pushNode(new HostNode({
               "instance": name,
               "hostname": hostNameFromHostPort(name),
               "proc": 'mongod',
               "shards": [],
               "role": (name === primary) ? 'PRIMARY' : 'SECONDARY',
               "connecting": false
            }));
         });
      }

      if (kind === 'sharded') {
         let shardDocs = [];
         try {
            shardDocs = db.adminCommand({ "listShards": 1 }).shards;
         } catch (e) {
            errors.push({
               "step": "listShards",
               "message": (e && (e.errmsg || e.message)) || String(e)
            });
            shardDocs = [];
         }
         if (Array.isArray(shardDocs)) {
            shardDocs.forEach(doc => {
               if (!doc) return;
               pushNode(new HostNode({
                  "instance": doc.host || doc._id,
                  "hostname": doc._id,
                  "proc": 'mongod',
                  "shards": doc._id != null ? [doc._id] : [],
                  "connecting": false
               }));
            });
         }
         const configSpec = discoverConfigConnectionString(errors);
         if (configSpec) {
            let setName = 'config';
            if (String(configSpec).includes('/')) {
               try { setName = parseReplSetHosts(configSpec).setName || setName; }
               catch (_) { /* keep config */ }
            }
            cluster.configSetName = setName;
            pushNode(new HostNode({
               "instance": configSpec,
               "hostname": setName,
               "proc": 'mongod',
               "shards": ['config'],
               "configsvr": true,
               "connecting": false
            }));
         }
      }

      return new TopologySnapshot({ cluster, connecting, nodes, errors });
   }
   static discover() {
      return TopologySnapshot.fromSession();
   }
   expandShardedMembers() {
      /*
       *  Replace listShards / config seed-list nodes with one HostNode per
       *  seed host. Connecting mongos stays. Used when sharded depth is expanded.
       */
      const connecting = this.connecting;
      const out = connecting ? [connecting] : [];
      const seen = new Set(out.map(n => n.instance));
      const pushNode = node => {
         if (!node || node.instance == null || seen.has(node.instance)) return;
         seen.add(node.instance);
         out.push(node);
      };
      (this.nodes || []).forEach(node => {
         if (!node || node.connecting) return;
         const hosts = replicaSeedHosts(node.instance);
         if (!hosts.length) {
            pushNode(node);
            return;
         }
         hosts.forEach(host => {
            pushNode(new HostNode({
               "instance": host,
               "hostname": hostNameFromHostPort(host),
               "proc": 'mongod',
               "shards": Array.isArray(node.shards) ? node.shards.slice() : [],
               "configsvr": node.configsvr === true,
               "connecting": false
            }));
         });
      });
      this.nodes = out;
      return this;
   }
   async materializeNodes({ depth, replica, sharded, gather, onProgress, poolSize, prepare, finish } = {}) {
      /*
       *  Connect to advertised remotes and run gather(node, { depth, session })
       *  on each child. session is mdblib.for(childDb). The children run
       *  together. poolSize is the shared driver cap and each child's
       *  maxPoolSize. Omitted, the child pool stays 2 and there is no gate.
       *  Shell commands still return on the current turn.
       *  Shared-tier /
       *  serverless / standalone are a no-op (M0/Flex compact/autoCompact
       *  cannot run; serverless has no replica seeds). Connecting node is
       *  skipped (already topology.aggregate).
       *  depth summary = $stats-depth gather; expanded = full catalog +
       *  $collStats (gather callback decides). Cluster kind selects the walk.
       *  replica / sharded alias depth. Sharded expanded fans out seed hosts.
       */
      const kind = (this.cluster && this.cluster.kind) || '';
      if (kind === 'sharedTier' || kind === 'serverless' || kind === 'standalone') {
         return this;
      }
      if (typeof gather !== 'function') {
         throw new Error('TopologySnapshot.materializeNodes requires gather');
      }
      depth = resolveTopologyDepth({ depth, replica, sharded });
      if (kind === 'sharded' && depth === 'expanded') this.expandShardedMembers();

      let parent;
      try {
         parent = decomposeParentUri(db.getMongo().getURI());
      } catch (e) {
         this.errors.push({
            "step": "parentUri",
            "message": (e && (e.errmsg || e.message)) || String(e)
         });
         return this;
      }

      const targets = (this.nodes || []).filter(n => n && n.connecting !== true);
      const pool = Math.floor(+poolSize);
      const childPool = (Number.isFinite(pool) && pool > 0) ? pool : 0;
      const gate = childPool ? createConcurrencyGate(childPool) : null;
      await mapPool(targets, targets.length || 1, async (node, i) => {
         if (typeof onProgress === 'function') {
            onProgress({ node, "index": i, "total": targets.length, depth });
         }
         await this.connectAndGather(node, {
            parent, gather, depth, "poolSize": childPool, gate, prepare, finish
         });
      });
      return this;
   }
   async connectAndGather(node, { parent, gather, depth, poolSize, gate, prepare, finish } = {}) {
      /*
       *  One child client. prepare runs on that session before gather, and
       *  finish runs on it before close. new Mongo() still returns on this
       *  turn. The hello probe is a driver command. Shell hello() stays the
       *  helper. Never send topologyVersion or maxAwaitTimeMS.
       */
      const host = node && node.instance;
      if (!host || host === 'sharded' || host === 'serverless' || host === 'sharedTier') {
         const message = 'no child host';
         node.error = message;
         this.errors.push({ "step": "connect", "instance": host || null, "message": message });
         return node;
      }
      await Promise.resolve();
      let mongo;
      let session;
      let helloDoc = {};
      let prepP;
      let prepState;
      let prepStarted = false;
      try {
         mongo = openChildMongo(childMongoUri(host, {
            parent,
            "maxPoolSize": poolSize || undefined
         }));
         const childDb = mongo.getDB(db.getName());
         clearSessionFor(childDb);
         session = mdblib.for(childDb);
         try {
            helloDoc = await awaitPlain(driverCommand(childDb.getSiblingDB('admin'), { "hello": 1 })) || {};
            rememberHelloDoc(helloDoc, sessionSlot(childDb));
         } catch (_) {
            helloDoc = {};
         }
         if (typeof prepare === 'function') {
            prepStarted = true;
            prepP = prepare(session, helloDoc, node);
         }
         // Snapshot commands share this client with the grant. init then
         // reads the cache. Shell sessionSnapshot() stays synchronous.
         if (helloDoc && Object.keys(helloDoc).length) {
            try { await fetchSessionSnapshot(childDb, helloDoc); }
            catch (_) { /* init takes the sync snapshot */ }
         }
         const keepShards = Array.isArray(node.shards) ? node.shards.slice() : [];
         node.init({ "connecting": false, "preserveInstance": true, "handle": childDb });
         if (keepShards.length && node.proc !== 'mongos') node.shards = keepShards;
         if (node.proc === 'mongos') node.role = 'mongos';
         else if (helloDoc.isWritablePrimary) node.role = 'PRIMARY';
         else if (helloDoc.secondary) node.role = 'SECONDARY';
         if (helloDoc.configsvr) node.configsvr = true;
         if (node.configsvr && (!Array.isArray(node.shards) || !node.shards.length)) {
            node.shards = ['config'];
         }
         if (prepP) prepState = await prepP;
         node.stats = await gather(node, { depth, session, gate });
         node.error = null;
      } catch (e) {
         const message = (e && (e.errmsg || e.message)) || String(e);
         node.error = message;
         node.stats = null;
         this.errors.push({
            "step": "gather",
            "instance": node.instance || host,
            "message": message
         });
      } finally {
         if (!prepStarted && typeof prepare === 'function') {
            // Connect failed before prepare. The caller can release a barrier.
            try { prepState = await prepare(null, helloDoc, node); }
            catch (_) { prepState = null; }
         }
         if (session && prepP && prepState === undefined) {
            try { prepState = await prepP; } catch (_) { prepState = null; }
         }
         if (session && typeof finish === 'function') {
            try { await finish(session, helloDoc, node, prepState); } catch (_) { /* caller records it */ }
         }
         closeChildMongo(mongo);
      }
      return node;
   }
}

class DbPathStats extends StorageMetrics {
   constructor(dto = {}) {
      super(dto);
      this.databases = Array.isArray(dto.databases) ? dto.databases : [];
      this.ncollections = dto.ncollections != null ? dto.ncollections : 0;
      this.nviews = dto.nviews != null ? dto.nviews : 0;
      this.namespaces = dto.namespaces != null ? dto.namespaces : 0;
      this.nindexes = dto.nindexes != null ? dto.nindexes : 0;
      this.fsUsedSize = dto.fsUsedSize != null ? dto.fsUsedSize : null;
      this.fsTotalSize = dto.fsTotalSize != null ? dto.fsTotalSize : null;
      this.host = (dto.host instanceof HostNode)
         ? dto.host
         : new HostNode(dto.host || {
            "instance": dto.instance,
            "hostname": dto.hostname,
            "proc": dto.proc,
            "dbPath": dto.dbPath,
            "shards": dto.shards
         });
   }
   init() {
      if (!(this.host instanceof HostNode)) this.host = new HostNode();
      this.host.init();
      return this;
   }
   get instance() { return this.host && this.host.instance; }
   get hostname() { return this.host && this.host.hostname; }
   get proc() { return this.host && this.host.proc; }
   get dbPath() { return this.host && this.host.dbPath; }
   get shards() { return (this.host && this.host.shards) || []; }
   openCollStats({ concurrency, onProgress, onDatabase, handle, gate } = {}) {
      /*
       *  $collStats pool that accepts a database as soon as its names exist.
       *  offer() adds that database. drain() waits until the queue is closed
       *  and every fetch has settled. Views stay nameOnly. handle is the
       *  Database for $collStats. Omitted, the shell client. The gate is the
       *  shared driver cap. The local pool is how many fetches this dbPath
       *  keeps queued behind that gate.
       */
      const pool = (Number.isFinite(+concurrency) && +concurrency > 0)
         ? Math.floor(+concurrency)
         : 8;
      const owningShardCache = new Map();
      const queue = [];
      let active = 0;
      let done = 0;
      let total = 0;
      let closed = false;
      let failure = null;
      const idle = [];
      const emit = (database) => {
         if (typeof onProgress !== 'function') return;
         onProgress({
            "database": database || null,
            "done": done,
            "inFlight": active,
            "queued": queue.length,
            "total": total
         });
      };
      const wake = () => {
         if (!closed || active !== 0 || queue.length !== 0) return;
         const waiters = idle.splice(0, idle.length);
         for (const resolve of waiters) resolve();
      };
      const pump = () => {
         while (active < pool && queue.length) {
            const item = queue.shift();
            active++;
            emit(item.state.database);
            runOne(item);
         }
         wake();
      };
      const runOne = async (item) => {
         try {
            await Promise.resolve();
            const fetch = () => item.coll.fetchStats(item.state.database.name, owningShardCache, handle);
            await (typeof gate === 'function' ? gate(fetch) : fetch());
         } catch (e) {
            failure = failure || e;
         } finally {
            active--;
            done++;
            item.state.remaining--;
            if (item.state.remaining === 0 && typeof onDatabase === 'function') {
               onDatabase(item.state.database);
            }
            emit(item.state.database);
            await Promise.resolve();
            pump();
         }
      };
      let drained = null;
      return {
         offer(database) {
            if (closed) return;
            const targets = database.catalogTargets();
            if (!targets.length) {
               if (typeof onDatabase === 'function') onDatabase(database);
               return;
            }
            const state = { database, "remaining": targets.length };
            total += targets.length;
            for (const coll of targets) queue.push({ state, coll });
            emit(database);
            pump();
         },
         drain() {
            if (!drained) {
               closed = true;
               pump();
               drained = (async () => {
                  if (active !== 0 || queue.length !== 0) {
                     await new Promise(resolve => { idle.push(resolve); });
                  }
                  if (failure) throw failure;
               })();
            }
            return drained;
         }
      };
   }
   async materialize({ concurrency, onProgress, onDatabase, handle, gate } = {}) {
      /*
       *  Global $collStats in-flight cap. onDatabase runs when each DB's
       *  collections complete (sort + free-space rollup). Views stay
       *  nameOnly. $stats is the caller's (applyDbStats / fetchDbStats).
       *  handle is the Database for $collStats. Omitted, the shell client.
       */
      const run = this.openCollStats({ concurrency, onProgress, onDatabase, handle, gate });
      for (const database of (this.databases || [])) run.offer(database);
      await run.drain();
      return this;
   }
}

function formatHudTime(s) {
   if (!Number.isFinite(s) || s < 0) return '--';
   const sec = Math.max(0, Math.floor(s));
   const m = Math.floor(sec / 60);
   const r = sec % 60;
   return m > 0 ? `${m}m${r}s` : `${r}s`;
}

class MiniHud {
   /*
    *  Single-line TTY progress. process.stdout.write('\\r'), never console.log.
    *  Disabled for json / non-TTY. clear() before the report so the bar is gone.
    */
   constructor({ enabled = false, throttleMs = 100 } = {}) {
      this.enabled = !!(enabled && typeof process !== 'undefined' && process.stdout && process.stdout.isTTY);
      this.throttleMs = throttleMs;
      this.lastWrite = 0;
      this.lastWidth = 0;
      this.startTime = Date.now();
   }

   bar(frac, width = 16) {
      const n = Math.max(1, width);
      const p = Number.isFinite(frac) ? Math.min(1, Math.max(0, frac)) : 0;
      const filled = Math.round(p * n);
      return '█'.repeat(filled) + '░'.repeat(n - filled);
   }

   render(line, { force = false } = {}) {
      if (!this.enabled) return;
      const now = Date.now();
      if (!force && now - this.lastWrite < this.throttleMs) return;
      this.lastWrite = now;
      const cols = (process.stdout.columns > 0) ? process.stdout.columns : 80;
      let msg = String(line || '').replace(/\s+/g, ' ').trim();
      let visual = stripAnsiMarkup(msg);
      const max = Math.max(1, cols - 1);
      if (visual.length > max) {
         visual = visual.slice(0, Math.max(1, cols - 2)) + '~';
         msg = visual;
      }
      const painted = applyAnsiTags(msg + '[/]');
      process.stdout.write('\r' + painted + '\x1b[K');
      this.lastWidth = visual.length;
   }

   clear() {
      if (!this.enabled || this.lastWidth === 0) return;
      process.stdout.write('\r\x1b[2K');
      this.lastWidth = 0;
   }
}

function createConcurrencyGate(limit) {
   /*
    *  One in-flight cap shared by every caller. The fast path checks and
    *  increments on this turn. A waiter inherits that slot from the caller
    *  that woke it, so the count does not drop and get taken twice.
    */
   const n = Math.max(1, Math.floor(+limit) || 1);
   let active = 0;
   const waiters = [];
   return async function gate(fn) {
      if (active >= n) {
         await new Promise(resolve => { waiters.push(resolve); });
      } else {
         active++;
      }
      try {
         return await fn();
      } finally {
         const wake = waiters.shift();
         if (wake) wake();
         else active--;
      }
   };
}

async function mapPool(items, concurrency, worker, onProgress) {
   /*
    *  Bounded async pool. Single-threaded next++ is safe. Yields before and after
    *  each item so sibling workers can start and the HUD can paint between
    *  sync mongosh commands.
    */
   const list = items || [];
   const results = new Array(list.length);
   if (!list.length) return results;
   const limit = Math.max(1, Math.min(Math.floor(+concurrency) || 1, list.length));
   let next = 0, inFlight = 0, done = 0;

   function emit() {
      if (typeof onProgress === 'function') {
         onProgress({
            "done": done,
            "inFlight": inFlight,
            "queued": Math.max(0, list.length - next),
            "total": list.length
         });
      }
   }

   async function runWorker() {
      while (true) {
         const idx = next++;
         if (idx >= list.length) return;
         inFlight++;
         emit();
         await Promise.resolve();
         try {
            results[idx] = await worker(list[idx], idx);
         } finally {
            inFlight--;
            done++;
            emit();
            await Promise.resolve();
         }
      }
   }

   await Promise.all(Array.from({ length: limit }, () => runWorker()));
   return results;
}

function formatTime(s) {
   return formatHudTime(s);
}

// 4096 integers is 16 KiB, under the 65536-byte getRandomValues quota.
// Each draw is one fresh value. The result is in [0, 1).
const randPool = new Uint32Array(4096);
let randPoolAt = randPool.length;

function $rand() {
   /*
    *  Preferred PRNG (Web Crypto)
    */
   if (randPoolAt >= randPool.length) {
      crypto.webcrypto.getRandomValues(randPool);
      randPoolAt = 0;
   }
   return randPool[randPoolAt++] / (Uint32MaxVal + 1);
}

function $ceil(num) {
   /*
    *  Choose your preferred ceiling operator
    */
   return Math.ceil(num);
}

function $floor(num) {
   /*
    *  Choose your preferred floor operator
    */
   return Math.floor(num);
}

function isReplSetOn(handle) {
   /*
    *  True when this Database's hello advertises hosts. No argument reads
    *  the shell client.
    */
   const doc = helloOn(handle) || {};
   return typeof doc.hosts !== 'undefined';
}

function isReplSet() {
   /*
    *  Shell-session replSet check. A second Database uses
    *  mdblib.for(handle).isReplSet.
    */
   return isReplSetOn(null);
}

function isShardedOn(handle) {
   /*
    *  True when this Database's client is a mongos. The flag lives on
    *  that client's snapshot. No argument reads the shell db.
    */
   return sessionSnapshot(handle).sharded === true;
}

function isSharded() {
   /*
    *  Shell-session mongos check. A second Database uses
    *  mdblib.for(handle).isSharded.
    */
   return isShardedOn(null);
}

function listDatabasesRequest(handle, dbFilter = /^.+/) {
   /*
    *  Shared listDatabases command. Atlas shared/serverless reject
    *  listDatabases.filter, so the regex still applies on the reply.
    */
   const target = databaseOf(handle);
   const atlasHide = hidesDbStatsFreeStorage(target);
   const command = {
      "listDatabases": 1,
      "nameOnly": true,
      "authorizedDatabases": !atlasHide
   };
   const filterRegex = new RegExp(dbFilter, 'i');
   const restricted = atlasHide ? ['admin', 'config', 'local'] : [];
   if (!atlasHide) command.filter = { "name": filterRegex };
   if (fCVOn(target, 4.4)) {
      command.comment = `list databases with ${__lib.name} v${__lib.version}`;
   }
   return { target, command, filterRegex, restricted };
}

function databaseNamesFromReply(dbs, filterRegex, restricted) {
   const rows = (dbs && Array.isArray(dbs.databases)) ? dbs.databases : [];
   return rows.map(({ name }) => name)
      .filter(namespace => !restricted.includes(namespace))
      .filter(namespace => filterRegex.test(namespace));
}

function getDBNames(dbFilter = /^.+/, handle) {
   /*
    *  getDBNames substitute for Mongo.getDBNames()
    *  Compass privilege-inferred admin/config/local ghosts are TABLED.
    *  No Database argument uses the shell client. A Database argument
    *  lists that client. for(handle).databases closes over it.
    *  This helper stays synchronous. fetchDbNames is the driver command.
    */
   const req = listDatabasesRequest(handle, dbFilter);
   const admin = req.target.getSiblingDB('admin');
   const options = { "readPreference": commandReadPreference(handle) };
   const dbs = shellVer(2.0)
      ? admin.runCommand(req.command, options)
      : admin.runCommand(req.command);
   return databaseNamesFromReply(dbs, req.filterRegex, req.restricted);
}

async function fetchDbNames(dbFilter = /^.+/, handle) {
   /*
    *  Async listDatabases. driver command() so a pool overlaps it.
    *  Same names as getDBNames. A direct connection stays on that member.
    *  Any other client uses primary, matching driverCommand.
    */
   const req = listDatabasesRequest(handle, dbFilter);
   const admin = req.target.getSiblingDB('admin');
   const dbs = await awaitPlain(driverCommand(admin, req.command));
   return databaseNamesFromReply(dbs, req.filterRegex, req.restricted);
}

/*
 *  System collection-name policy (shared by dbstats filter.system, catalog builders)
 *  "System" here means collection/view names: system.* or replset.* (not admin/config/local DBs).
 */

function isSystemCollectionName(name = '') {
   return /^(system\..+|replset\..+)$/.test(String(name));
}

function normalizeSystemFilter(system = true) {
   /*
    *  true | 'include' → include (default)
    *  false | 'exclude' → omit system/replset names
    *  'only' → system/replset names only
    */
   if (system === false || system === 'exclude') return 'exclude';
   if (system === 'only') return 'only';
   return 'include';
}

function acceptSystemCollectionName(name, system = true) {
   const mode = normalizeSystemFilter(system);
   const isSys = isSystemCollectionName(name);
   if (mode === 'exclude') return !isSys;
   if (mode === 'only') return isSys;
   return true;
}

function systemCollectionFilter(system = true) {
   /*
    *  Predicate for getCollectionInfos results: ({ name }) => boolean
    */
   return ({ name }) => acceptSystemCollectionName(name, system);
}

/*
 *  Versioned helper commands
 */

function parseVer(s) {
   const m = String(s ?? '').match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
   return m ? [+m[1], +m[2], +(m[3] || 0)] : null;
}

function specToTuple(ver) {
   if (typeof ver === 'number') {
      if (Number.isInteger(ver)) return [ver, 0, 0];
      const m = String(ver).match(/^(\d+)\.(\d+)/);
      return m ? [+m[1], +m[2], 0] : null;
   }
   return parseVer(ver);
}

function cmpVer(a, b) {
   if (!a || !b) return NaN;
   for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
   }
   return 0;
}

function verNumber(tuple) {
   // 2.10 → 2.010; 2.1 → 2.001 (do not use +"x.y")
   return tuple[0] + tuple[1] / 1000 + tuple[2] / 1000000;
}

function verAtLeast(parsed, ver) {
   const need = specToTuple(ver);
   return !!(parsed && need && cmpVer(parsed, need) >= 0);
}

const sessionByMongo = new WeakMap();
let unboundSession = null;

function blankSession() {
   return {
      "cached": null,
      "helloDoc": null,
      "serverVerParsed": null,
      "serverVerString": null,
      "shellPid": null,
      "shellNonce": null,
      "bsonLimits": null
   };
}

function mongoKey(handle) {
   try {
      const target = (handle && typeof handle.getMongo === 'function') ? handle : db;
      if (target && typeof target.getMongo === 'function') return target.getMongo();
   } catch (_) { /* no client yet */ }
   return null;
}

function sessionSlot(handle) {
   /*
    *  One snapshot per Mongo client. Sibling databases share a client.
    *  A second member does not. No client yet uses one unbound slot.
    */
   const mongo = mongoKey(handle);
   if (!mongo) {
      if (!unboundSession) unboundSession = blankSession();
      return unboundSession;
   }
   let slot = sessionByMongo.get(mongo);
   if (!slot) {
      slot = blankSession();
      sessionByMongo.set(mongo, slot);
   }
   return slot;
}

function clearSessionFor(handle) {
   /*
    *  Drop the snapshot for this Database's client. The next read probes
    *  again. Free helpers pass no argument and clear the shell client.
    */
   const mongo = mongoKey(handle);
   if (!mongo) {
      unboundSession = blankSession();
      return;
   }
   sessionByMongo.set(mongo, blankSession());
}

function databaseOf(handle) {
   if (handle && typeof handle.adminCommand === 'function') return handle;
   return db;
}

function rememberHelloDoc(doc, slot) {
   const bag = slot || sessionSlot();
   if (doc && typeof doc === 'object') {
      bag.helloDoc = doc;
      if (bag.cached) bag.cached.helloDoc = doc;
   }
   return doc;
}

function rememberServerVerParsed(parsed, slot) {
   const bag = slot || sessionSlot();
   if (parsed) {
      bag.serverVerParsed = parsed;
      if (bag.cached) bag.cached.serverVerParsed = parsed;
   }
   return parsed;
}

function rememberServerVerString(value, slot) {
   const bag = slot || sessionSlot();
   if (typeof value === 'string' && value) {
      bag.serverVerString = value;
      if (bag.cached) bag.cached.serverVerString = value;
   }
   return bag.serverVerString;
}

function formatParsedVer(parsed) {
   if (!parsed) return '';
   return `${parsed[0]}.${parsed[1]}.${parsed[2]}`;
}

function serverVerString(handle) {
   /*
    *  Cached binary version string (serverStatus.version / sidecar).
    *  Empty when that slot has not stored one. Does not call version().
    *  No argument reads the shell client's slot. A Database reads that
    *  client's slot.
    */
   const slot = sessionSlot(handle);
   if (slot.serverVerString) return slot.serverVerString;
   if (slot.cached && slot.cached.serverVerString) {
      slot.serverVerString = slot.cached.serverVerString;
      return slot.serverVerString;
   }
   const parsed = slot.serverVerParsed
      || (slot.cached && slot.cached.serverVerParsed);
   const formatted = formatParsedVer(parsed);
   if (formatted) rememberServerVerString(formatted, slot);
   return formatted;
}

function ensureServerFloor(slot) {
   /*
    *  mongod/s 4.4 floor after the snapshot has a binary version.
    *  Sets __mdblibServerUnsupported once; does not print.
    */
   if (typeof __mdblibServerUnsupported !== 'undefined') return;
   const bag = slot || sessionSlot();
   const parsed = bag.serverVerParsed
      || (bag.cached && bag.cached.serverVerParsed);
   if (parsed && !verAtLeast(parsed, 4.4)) {
      __mdblibServerUnsupported = bag.serverVerString || formatParsedVer(parsed);
   }
}

function cachedServerVerParsed(handle) {
   const slot = sessionSlot(handle);
   if (slot.serverVerParsed) return slot.serverVerParsed;
   if (slot.cached && slot.cached.serverVerParsed) {
      slot.serverVerParsed = slot.cached.serverVerParsed;
      return slot.serverVerParsed;
   }
   const parsed = parseVer(databaseOf(handle).version());
   if (parsed) rememberServerVerString(formatParsedVer(parsed), slot);
   return rememberServerVerParsed(parsed, slot);
}

function serverVerOn(handle, ver = false) {
   /*
    *  Binary version for this Database's client. Predicate form passes
    *  the floor (4.4, 8). Getter is major.minor.patch with integer minors
    *  (2.10 ≠ 2.1). Uses the slot when the snapshot already stored it,
    *  otherwise version() on that Database.
    */
   const parsed = cachedServerVerParsed(handle);
   if (ver === false) return parsed ? verNumber(parsed) : 0;
   return verAtLeast(parsed, ver);
}

function serverVer(ver = false) {
   /*
    *  Shell-session binary version. serverVer(4.4) / serverVer(8).
    *  A second Database uses serverVerOn or mdblib.for(handle).serverVer.
    */
   return serverVerOn(null, ver);
}

function fCVOn(handle, ver = false) { // Atlas M0/Flex: getParameter FCV restricted
   /*
    *  Feature compatibility version for this Database's client.
    *  getParameter when present. On mongos that document wins (do not
    *  require process == mongod). Unavailable FCV falls back to the
    *  binary version (M0/Flex by design).
    */
   const parsed = sessionSnapshot(handle).fcvParsed;
   if (ver === false) return parsed ? verNumber(parsed) : 0;
   return verAtLeast(parsed, ver);
}

function fCV(ver = false) {
   /*
    *  Shell-session feature compatibility version.
    *  A second Database uses fCVOn or mdblib.for(handle).fCV.
    */
   return fCVOn(null, ver);
}

function hostOn(handle) {
   /*
    *  Snapshot hostname for this Database's client. Sibling databases
    *  share it. This is the string on the snapshot. hostInfo() is the
    *  full document. Free hostInfo() stays the shell helper.
    */
   const snap = sessionSnapshot(handle) || {};
   return snap.hostname == null ? '' : String(snap.hostname);
}

function shellVer(ver = false) {
   /*
    *  mongosh version. Predicate: shellVer(2.0). Getter uses integer minors.
    */
   const parsed = parseVer(version());
   if (ver === false) return parsed ? verNumber(parsed) : 0;
   return verAtLeast(parsed, ver);
}

function helloOn(handle, refresh) {
   /*
    *  { hello: 1 } on this Database, stored on its Mongo client.
    *  helloOn(handle, true) re-probes. SERVER-49989: send hello, do not
    *  wrap isMaster. Never pass topologyVersion / maxAwaitTimeMS.
    *  Shell adminCommand is synchronous. db.hello() stays live.
    */
   const slot = sessionSlot(handle);
   const target = databaseOf(handle);
   if (refresh !== true && slot.helloDoc) return slot.helloDoc;
   const doc = target.adminCommand({ "hello": 1 }) || {};
   return rememberHelloDoc(doc, slot);
}

function hello(refresh) {
   /*
    *  Shell-session hello. hello(true) re-probes the shell client.
    *  A second Database uses helloOn or mdblib.for(handle).hello.
    */
   return helloOn(null, refresh);
}

function hostNameFromHostPort(value) {
   /*
    *  Bare hostname from host:port, [IPv6]:port, or a bare host.
    *  serverStatus().host and hello().me are typically host:port.
    */
   const s = (value == null) ? '' : String(value);
   if (!s) return '';
   if (s.charAt(0) === '[') {
      const end = s.indexOf(']');
      return (end > 1) ? s.substring(1, end) : s;
   }
   const first = s.indexOf(':');
   const last = s.lastIndexOf(':');
   if (first === -1) return s;
   if (first !== last) return s; // IPv6 without brackets
   return (/^\d+$/).test(s.substring(last + 1)) ? s.substring(0, last) : s;
}

function hostInfo(handle) {
   /*
    *  Forward compatibility with db.hostInfo().
    *  No argument uses the shell client. A Database argument reads that
    *  client. for(handle).hostInfo closes over it. host() stays the
    *  snapshot hostname.
    *  Hostname: hostInfo.system.hostname, else serverStatus().host (M0/Flex),
    *  else hello().me (mongod; often absent on mongos), else unknown.
    *  mongos: hello().msg === 'isdbgrid' / serverStatus().process === 'mongos';
    *  the mongos host name is OS hostname or serverStatus().host, not hello().me.
    */
   const bound = handle && typeof handle.adminCommand === 'function';
   const target = databaseOf(handle);
   let info = {};
   try {
      info = target.hostInfo() || {};
   } catch (_) {
      // Atlas M0/Flex, serverless, or unauthorized
   }

   const existing = (info.system && info.system.hostname) ? String(info.system.hostname) : '';
   if (existing) return info;

   let hostname = '';
   try {
      let status;
      if (bound) {
         let readPref = 'primaryPreferred';
         try {
            if (helloOn(target).secondary) readPref = 'secondaryPreferred';
         } catch (_) { /* primaryPreferred */ }
         status = serverStatus({}, readPref, target);
      } else {
         status = serverStatus();
      }
      hostname = hostNameFromHostPort(status && status.host);
   } catch (_) { /* fall through */ }

   if (!hostname) {
      try {
         const helloDoc = bound ? helloOn(target) : hello();
         hostname = hostNameFromHostPort(helloDoc.me);
         if (!hostname && helloDoc.msg !== 'isdbgrid' && typeof helloDoc.me === 'undefined') {
            hostname = 'serverless';
         }
      } catch (_) { /* fall through */ }
   }

   if (!hostname) hostname = 'unknown';
   if (typeof info.system === 'undefined') info.system = {};
   info.system.hostname = hostname;
   return info;
}

function serverCmdLineOpts(handle) {
   /*
    *  Forward compatibility with db.serverCmdLineOpts().
    *  No argument uses the shell client. A Database argument reads that
    *  client. for(handle).serverCmdLineOpts closes over it.
    *  A denied command returns parsed.storage.dbPath "unknown".
    */
   const target = databaseOf(handle);
   let opts = {};
   try {
      opts = target.serverCmdLineOpts() || {};
   } catch (_) {
      opts = { "parsed": { "storage": { "dbPath": "unknown" } } };
   }

   if (typeof opts.parsed.storage === 'undefined') {
      opts = { "parsed": { "storage": { "dbPath": "unknown" } } };
   }

   return opts;
}

function atlasDeployment(helloDoc = {}, hostInfoDoc = {}, hostInfoError = null, serverStatusDoc = {}) {
   /*
    *  Atlas platform from probes the caller already took. Does not call
    *  the server. sharedTier is M0/Flex (hostInfo AtlasError, or ok != 1).
    *  dedicatedShardedCluster / dedicatedReplicaSet need atlasVersion or a
    *  *.mongodb.net hostname. serverless is the deprecated platform string
    *  when hello().me is absent on a non-mongos.
    */
   const hello = helloDoc || {};
   const info = hostInfoDoc || {};
   const status = serverStatusDoc || {};
   const helloMsg = hello.msg;
   const isMongos = helloMsg == 'isdbgrid';
   let hostname = (info.system && info.system.hostname)
      ? String(info.system.hostname)
      : '';
   if (!hostname) hostname = hostNameFromHostPort(status.host);
   if (!hostname) {
      hostname = hostNameFromHostPort(hello.me);
      if (!hostname && helloMsg !== 'isdbgrid' && typeof hello.me === 'undefined') {
         hostname = 'serverless';
      }
   }
   if (!hostname) hostname = 'unknown';
   const isSharedTier = hostInfoError
      ? (hostInfoError.codeName == 'AtlasError')
      : (info.ok != 1);
   const atlasVersion = status.atlasVersion || false;
   const isAtlas = !!(atlasVersion || (typeof hostname === 'string' && hostname.endsWith('.mongodb.net')));
   let platform = false;
   if (isMongos && isAtlas && hostname != 'serverless') platform = 'dedicatedShardedCluster';
   else if (!isMongos && isAtlas && isSharedTier) platform = 'sharedTier';
   else if (!isMongos && isAtlas) platform = 'dedicatedReplicaSet';
   else if (hostname == 'serverless') platform = 'serverless';
   return { hostname, platform, isMongos, isAtlas, isSharedTier };
}

function sessionSnapshot(handle) {
   /*
    *  First-read session facts: atlas platform, fCV, isSharded.
    *  Stored on the Mongo client. No argument reads the shell db.
    *  A Database argument reads that handle and does not assign db.
    *  hello (cached), then serverStatus({ wiredTiger: 1 }). Atlas shared-tier
    *  (atlasVersion or *.mongodb.net host, no wiredTiger, not isdbgrid)
    *  skips hostInfo / getParameter / listShards. Auto catalog still tries
    *  $listCatalog on that tier. hello() / serverVer() reuse helloDoc and
    *  serverVerParsed on the client this call reads. serverStatus gets the read
    *  preference from that hello. A thrown hello falls through to
    *  primaryPreferred. hello msg isdbgrid still means sharded when
    *  serverStatus is {ok:0} and listShards did not return shards. proc
    *  unknown is not cached. Binary version prefers serverStatus.version
    *  then the sidecar / db.version(); fCV falls back to that binary
    *  (M0/Flex getParameter denial).
    */
   const slot = sessionSlot(handle);
   const target = databaseOf(handle);
   if (slot.cached) return slot.cached;

   let helloDoc = slot.helloDoc;
   if (!helloDoc) {
      try {
         helloDoc = helloOn(target) || {};
      } catch (_) {
         helloDoc = {};
      }
   }
   const helloMsg = helloDoc.msg || false;
   const statusReadPref = helloDoc.secondary ? 'secondaryPreferred' : 'primaryPreferred';

   const ss = serverStatus({ "wiredTiger": 1 }, statusReadPref, target);
   const ssHost = (ss && typeof ss.host === 'string') ? ss.host : '';
   const looksSharedTier = !!(ss && ss.ok)
      && helloMsg !== 'isdbgrid'
      && !ss.wiredTiger
      && !!(ss.atlasVersion || (ssHost.indexOf('.mongodb.net') !== -1));

   let hostInfoDoc = {};
   let hostInfoError = null;
   if (!looksSharedTier) {
      try {
         hostInfoDoc = target.hostInfo() || {};
      } catch (e) {
         hostInfoError = e;
         hostInfoDoc = {};
      }
   }

   const {
      "hostname": hostname,
      "platform": atlasPlatform
   } = atlasDeployment(helloDoc, hostInfoDoc, hostInfoError, ss);

   let serverVerParsed = slot.serverVerParsed
      || parseVer(ss && ss.version);
   if (!serverVerParsed) serverVerParsed = parseVer(target.version());
   rememberServerVerParsed(serverVerParsed, slot);
   rememberServerVerString((ss && ss.version) || formatParsedVer(serverVerParsed), slot);

   let fcvParsed = serverVerParsed;
   let shardDocs = false;
   if (!looksSharedTier) {
      let fcvCmd = {};
      try {
         fcvCmd = target.adminCommand({ "getParameter": 1, "featureCompatibilityVersion": 1 });
      } catch (_) {
         fcvCmd.ok = 0;
      }
      const raw = fcvCmd.featureCompatibilityVersion;
      const versionStr = (typeof raw === 'string') ? raw : raw && raw.version;
      fcvParsed = parseVer(versionStr) || serverVerParsed;
      try {
         shardDocs = target.adminCommand({ "listShards": 1 }).shards;
      } catch (_) {
         shardDocs = false;
      }
   }
   const shardedProc = (ss.ok) ? ss.process
      : (shardDocs) ? 'mongos'
         : (helloMsg == 'isdbgrid') ? 'mongos'
            : 'unknown';
   const sharded = shardedProc === 'mongos';
   const proc = (ss.ok) ? ss.process
      : (helloMsg == 'isdbgrid') ? 'mongos'
         : (typeof helloDoc.setName !== 'undefined') ? 'mongod'
            : 'unknown';
   const shardIds = Array.isArray(shardDocs)
      ? shardDocs.map(({ _id }) => _id)
      : null;

   const snap = {
      atlasPlatform,
      fcvParsed,
      serverVerParsed,
      "serverVerString": slot.serverVerString || formatParsedVer(serverVerParsed),
      helloDoc,
      sharded,
      hostname,
      proc,
      shardIds
   };
   // A missed probe must not stick for the session. M0/Flex still caches:
   // proc is known and fCV falls back to the binary version.
   if (proc !== 'unknown') {
      slot.cached = snap;
      if (helloDoc && Object.keys(helloDoc).length) slot.helloDoc = helloDoc;
      ensureServerFloor(slot);
   }
   return snap;
}

async function settleDriverCommand(promise) {
   try {
      return { "doc": await awaitPlain(promise) || {}, "error": null };
   } catch (error) {
      return { "doc": {}, error };
   }
}

async function fetchSessionSnapshot(handle, helloDoc) {
   /*
    *  First snapshot from driver commands, using a hello already stored.
    *  A mongod hello names the process, so listShards stays off this path.
    *  hostInfo, buildInfo, getParameter, and getCmdLineOpts run together.
    *  The next sessionSnapshot() is the cache. Shell sessionSnapshot(),
    *  hostInfo(), and serverCmdLineOpts() stay synchronous.
    *  An empty hello, or a buildInfo miss, returns null and leaves the
    *  slot for the sync snapshot.
    */
   const slot = sessionSlot(handle);
   if (slot.cached) return slot.cached;
   const hello = (helloDoc && typeof helloDoc === 'object') ? helloDoc : (slot.helloDoc || {});
   if (!hello || !Object.keys(hello).length) return null;
   const isMongos = hello.msg === 'isdbgrid';
   const isMongod = !isMongos && typeof hello.setName !== 'undefined';
   if (!isMongos && !isMongod) return null;

   const admin = databaseOf(handle).getSiblingDB('admin');
   const jobs = {
      "fcv": driverCommand(admin, { "getParameter": 1, "featureCompatibilityVersion": 1 }),
      "build": driverCommand(admin, { "buildInfo": 1 }),
      "host": driverCommand(admin, { "hostInfo": 1 })
   };
   if (isMongod) jobs.opts = driverCommand(admin, { "getCmdLineOpts": 1 });
   else jobs.shards = driverCommand(admin, { "listShards": 1 });

   const settled = {};
   await Promise.all(Object.keys(jobs).map(async (key) => {
      settled[key] = await settleDriverCommand(jobs[key]);
   }));

   const build = settled.build.doc;
   const serverVerParsed = parseVer(build && build.version);
   if (!serverVerParsed) return null;
   const raw = settled.fcv.doc && settled.fcv.doc.featureCompatibilityVersion;
   const versionStr = (typeof raw === 'string') ? raw : raw && raw.version;
   const fcvParsed = parseVer(versionStr) || serverVerParsed;

   let storageDbPath;
   if (isMongod) {
      const parsed = settled.opts.doc && settled.opts.doc.parsed;
      const path = parsed && parsed.storage && parsed.storage.dbPath;
      storageDbPath = (typeof path === 'string' && path) ? path : 'unknown';
   }

   const deployed = atlasDeployment(hello, settled.host.doc, settled.host.error, {});
   const shardDocs = isMongos && Array.isArray(settled.shards.doc.shards)
      ? settled.shards.doc.shards
      : false;
   const snap = {
      "atlasPlatform": deployed.platform,
      fcvParsed,
      serverVerParsed,
      "serverVerString": (build && build.version) || formatParsedVer(serverVerParsed),
      "helloDoc": hello,
      "sharded": isMongos,
      "hostname": deployed.hostname,
      "proc": isMongos ? 'mongos' : 'mongod',
      "shardIds": Array.isArray(shardDocs) ? shardDocs.map(({ _id }) => _id) : null,
      storageDbPath
   };
   slot.cached = snap;
   slot.helloDoc = hello;
   rememberServerVerParsed(serverVerParsed, slot);
   rememberServerVerString(snap.serverVerString, slot);
   ensureServerFloor(slot);
   return snap;
}

function identityOn(handle) {
   /*
    *  Who this Database is. hello stays on this handle's Mongo client.
    *  sameMongoAsParent compares that client to the shell db. A sibling
    *  database shares the client. A direct member does not. Shell hello,
    *  not the driver command() promise.
    */
   const target = databaseOf(handle);
   let helloDoc = {};
   let error = null;
   try {
      helloDoc = helloOn(target) || {};
   } catch (e) {
      error = (e && (e.errmsg || e.message)) || String(e);
      helloDoc = {};
   }
   let sameMongoAsParent = false;
   try {
      sameMongoAsParent = target.getMongo() === db.getMongo();
   } catch (_) {
      sameMongoAsParent = false;
   }
   const identity = {
      "dbName": target.getName(),
      "me": helloDoc.me == null ? null : helloDoc.me,
      "msg": helloDoc.msg == null ? null : helloDoc.msg,
      "writable": helloDoc.isWritablePrimary === true || helloDoc.ismaster === true,
      "secondary": helloDoc.secondary === true,
      "sameMongoAsParent": sameMongoAsParent
   };
   if (error) identity.error = error;
   return identity;
}

function scopeOn(handle) {
   /*
    *  dbStats for this Database only. Not stored on the Mongo snapshot.
    *  scale 1. $stats() remains the shell helper and the full document.
    *  for(handle).stats is that document on the bound Database.
    */
   const target = databaseOf(handle);
   const dbName = target.getName();
   try {
      const stats = target.stats(1) || {};
      return {
         "dbName": dbName,
         "collections": stats.collections,
         "objects": stats.objects
      };
   } catch (e) {
      return {
         "dbName": dbName,
         "error": (e && (e.errmsg || e.message)) || String(e)
      };
   }
}

mdblib = {
   for(handle) {
      /*
       *  Bound facade. The methods close over this Database.
       *  Does not assign the global db, open a client, or set read preference.
       *  Shell commands stay synchronous. identity and scope are not cached
       *  as a second snapshot. scope is not stored on the Mongo client.
       *  serverVer, fCV, host, and isSharded read this client's slot.
       *  hostInfo is the full document on this client. serverCmdLineOpts is
       *  that client's command document. serverStatus runs on this client.
       *  isAtlasPlatform reads this client's snapshot slot. pid and nonce
       *  are cached on this client's slot. bsonMax, maxMessageSizeBytes,
       *  and maxWriteBatchSize come from this client's hello. stats and
       *  collStats
       *  run on this Database. databases lists that
       *  client. collections lists this Database. listCatalog and catalog
       *  run on this client.
       */
      const target = databaseOf(handle);
      return {
         "db": target,
         "hello": (refresh) => helloOn(target, refresh),
         "name": () => target.getName(),
         "identity": () => identityOn(target),
         "snapshot": () => sessionSnapshot(target),
         "scope": () => scopeOn(target),
         "serverVer": (ver) => serverVerOn(target, ver),
         "serverVerString": () => serverVerString(target),
         "fCV": (ver) => fCVOn(target, ver),
         "host": () => hostOn(target),
         "hostInfo": () => hostInfo(target),
         "serverCmdLineOpts": () => serverCmdLineOpts(target),
         "serverStatus": (opts, readPref) => serverStatus(opts, readPref, target),
         "isAtlasPlatform": (type) => isAtlasPlatform(type, target),
         "pid": () => shellPid(target),
         "nonce": () => shellNonce(target),
         "bsonMax": () => bsonLimits(target).bsonMax,
         "maxMessageSizeBytes": () => bsonLimits(target).maxMessageSizeBytes,
         "maxWriteBatchSize": () => bsonLimits(target).maxWriteBatchSize,
         "isSharded": () => isShardedOn(target),
         "stats": (dbName) => $stats(dbName, target),
         "collStats": (collName, owningShardCache) => $collStats(
            target.getName(), collName, owningShardCache, target
         ),
         "isReplSet": () => isReplSetOn(target),
         "databases": (dbFilter) => getDBNames(dbFilter, target),
         "collections": (filter, options) => fetchCollectionInfos(
            target.getName(), filter, options, target
         ),
         "listCatalog": () => $listCatalog(target),
         "catalog": (mode, opts) => listCatalogSnapshot(mode, opts, target)
      };
   },
   identity(handle) {
      return identityOn(handle);
   }
};

function isAtlasPlatform(type = null, handle) {
   /*
    *  Atlas deployment platform. No Database uses the shell client.
    *  A Database in the second argument reads that client.
    *  for(handle).isAtlasPlatform closes over it.
    *  No type returns the platform string, or false when this is not Atlas.
    *  A type returns whether the platform equals that string.
    */
   const platform = sessionSnapshot(handle).atlasPlatform;
   if (type == null) return platform;
   return platform == type;
}

function hidesDbStatsFreeStorage(handle) {
   /*
    *  Atlas M0/Flex (sharedTier) and serverless omit reusable bytes on db.stats().
    *  A 0 from that command is not an empty free list. Collection $collStats may
    *  still expose WT block-manager reuse; dbstats rolls those up as a lower bound.
    *  No argument reads the shell client. A Database reads that client.
    */
   const platform = sessionSnapshot(handle).atlasPlatform;
   return platform === 'sharedTier' || platform === 'serverless';
}

const SERVER_STATUS_IDENTITY_KEYS = new Set([
   "ok", "host", "version", "process", "pid",
   "uptime", "uptimeMillis", "uptimeEstimate", "localTime",
   "$clusterTime", "operationTime", "clusterTime",
   "errmsg", "code", "codeName", "errorLabels"
]);
const SERVER_STATUS_OPTIONS_DEFAULTS = { "none": true }; // 8.3 exclude-all; pre-8.3 learned below
function absorbServerStatusKeys(ss) {
   /*
    *  Pre-8.3 ignores none:true; learn section names from a fat reply
    *  and exclude them on later calls. Skip identity/command fields.
    */
   if (!ss || typeof ss !== 'object' || ss.ok === 0) return false;
   let grew = false;
   for (const key of Object.keys(ss)) {
      if (SERVER_STATUS_IDENTITY_KEYS.has(key)) continue;
      if (Object.prototype.hasOwnProperty.call(SERVER_STATUS_OPTIONS_DEFAULTS, key)) continue;
      SERVER_STATUS_OPTIONS_DEFAULTS[key] = false;
      grew = true;
   }
   return grew;
}

function serverStatus(serverStatusOptions = {}, statusReadPref, handle) {
   /*
    *  opt-in version of db.serverStatus().
    *  Second argument:
    *    undefined — that client's hello when a Database was passed,
    *      otherwise the shell hello(). secondary selects
    *      secondaryPreferred, otherwise primaryPreferred. Not the stats
    *      readPref.
    *    string — that read preference, no extra hello().
    *    null — no read preference and no hello(); the command runs on the
    *      connected member (autoCompact's poll).
    *  A thrown command returns { ok: 0, error } and does not throw.
    *  error is the caught value. Callers that already pass a read
    *  preference are unchanged. The third argument is a Database. Omitted,
    *  the command uses the shell db. An omitted read preference uses that
    *  Database's hello when a Database was passed, and the shell hello
    *  otherwise. null still skips hello.
    */
   const bound = handle && typeof handle.adminCommand === 'function';
   const target = bound ? handle : db;
   let commandOptions;
   if (statusReadPref !== null) {
      let readPreference = statusReadPref;
      if (typeof readPreference === 'undefined') {
         let onSecondary = false;
         try {
            onSecondary = bound ? !!helloOn(handle).secondary : !!hello().secondary;
         } catch (_) {
            onSecondary = false;
         }
         readPreference = onSecondary ? 'secondaryPreferred' : 'primaryPreferred';
      }
      commandOptions = { "readPreference": readPreference };
   }

   const command = {
      "serverStatus": true,
      ...SERVER_STATUS_OPTIONS_DEFAULTS,
      ...serverStatusOptions
   };
   let serverStatusResults = {};
   try {
      serverStatusResults = commandOptions
         ? target.adminCommand(command, commandOptions)
         : target.adminCommand(command);
      absorbServerStatusKeys(serverStatusResults);
   } catch (e) {
      serverStatusResults = { "ok": 0, "error": e };
      if (e && typeof e === 'object') {
         if (e.code != null) serverStatusResults.code = e.code;
         if (e.codeName != null) serverStatusResults.codeName = e.codeName;
         if (e.errmsg != null) serverStatusResults.errmsg = e.errmsg;
         else if (e.message != null) serverStatusResults.errmsg = e.message;
      }
   }

   return serverStatusResults;
}

if (typeof bsonsize === 'undefined') {
   /*
    *  Forward compatibility with bsonsize()
    */
   bsonsize = arg => Object.getPrototypeOf(Object).bsonsize(arg);
}

if (typeof Object.getPrototypeOf(UUID()).base64 === 'undefined') {
   // Old-shell BinData.base64(); method so this is the Binary.
   Object.getPrototypeOf(UUID()).base64 = function () {
      return this.toString('base64');
   };
}

if (typeof hex_md5 === 'undefined') {
   hex_md5 = arg => crypto.createHash('md5').update(arg).digest('hex');
}

if (typeof tojson === 'undefined') {
   /*
    *  Compatibility with tojson()
    */
   tojson = arg => util.inspect(arg, { "depth": null, "colors": true });
}

/*
 *  Helper functions
 *
 *  Document generators and their data live in fuzzer-lib.js, which
 *  fuzzer.js loads after this file. That includes idiomas, the
 *  int32/int64/dec128 bounds, the phrase lists, the Benford tables,
 *  K, the country table, and the $ helpers those schemas call,
 *  including $genRandFrom. $genUniform still calls $getRandNum from
 *  that file. $genRandIntIncPareto still calls $getRandIntInc from
 *  that file. The temperature converters stay here and read K from
 *  that file.
 */

const Uint32MaxVal = Math.pow(2, 32) - 1;
const WIREDTIGER_MIN_ALLOC_SIZE = 4096;             // 4 KiB: WT allocation_size / empty-file floor (display, not a stored substitute)
const WIREDTIGER_MIN_RECLAIM_SIZE_V8 = 1048576;     // 1 MiB: WT skips compact when recoverable bytes are smaller (v8+)
const WIREDTIGER_MIN_RECLAIM_SIZE_LEGACY = 2097152; // 2 MiB: same floor on pre-v8

function compactionHelper(type = 'collection', storageSize, freeStorageSize) {
   /*
    *  Worth compacting? No numeric defaults: omitted storage is not the
    *  4 KiB display floor, and omitted free is unknown, not an empty list.
    */
   if (freeStorageSize == null || Number.isNaN(+freeStorageSize) || !(+storageSize > 0)) return false;
   const compactCollectionThreshold = 0.2; // 20% reusable collection bytes
   const compactIndexThreshold = 0.5;      // 50% reusable index bytes
   const minReclaimBytes = serverVer(8)
      ? WIREDTIGER_MIN_RECLAIM_SIZE_V8
      : WIREDTIGER_MIN_RECLAIM_SIZE_LEGACY;
   const syncThreshold = 0.5;              // 50% total dbPath reusable bytes
   // WT skips when recoverable bytes are below this floor (block_compact: "can't recover at least 1MB").
   // File size is implied: freeStorageSize ≤ storageSize, so a 1 MiB reclaim floor is also a 1 MiB file floor.
   const reclaimThreshold = +freeStorageSize > minReclaimBytes;
   const freeThreshold = freeStorageSize / storageSize;

   return (type == 'collection' && reclaimThreshold && freeThreshold > compactCollectionThreshold) ? true
      : (type == 'index' && reclaimThreshold && freeThreshold > compactIndexThreshold) ? true
         : (type == 'dbPath' && reclaimThreshold && freeThreshold > syncThreshold) ? true
            : false;
};

function $getRandInt(min = 0, max = 1) {
   /*
    *  generate random integer
    */
   min = $ceil(min);
   max = $floor(max);

   return $floor($rand() * (max - min) + min);
}

function $genRandIncPareto(min, alpha = 1.161) {
   /*
    *  min is the lowest possible value that can be returned
    *  alpha controls the "shape" of the distribution
    */
   const u = 1.0 - $rand();

   return min / Math.pow(u, (1.0 / alpha));
}

function $genRandIntIncPareto(min, max, alpha = 1.161) {
   /*
    *  integer in [min, max]
    *  alpha controls the shape. A smaller alpha stretches the tail toward max.
    *  min below 1 has no Pareto xmin, so that draw is uniform on the bounds.
    */
   min = $floor(+min);
   max = $floor(+max);
   if (!Number.isFinite(min))
      min = 1;
   if (!Number.isFinite(max))
      max = min;
   if (max < min) {
      const swap = min;
      min = max;
      max = swap;
   }
   if (min === max)
      return min;
   if (!(alpha > 0) || !Number.isFinite(+alpha))
      alpha = 1.161;
   if (!(min > 0))
      return $getRandIntInc(min, max);
   // Truncated Pareto on [min, max + 1), then floor, so max is included.
   const u = $rand();
   const hi = max + 1;
   const cut = 1 - Math.pow(min / hi, alpha);
   const x = min / Math.pow(1 - u * cut, 1 / alpha);
   let k = $floor(x);
   if (k < min)
      k = min;
   if (k > max)
      k = max;
   return k;
}

function $genNormal(mu, sigma) {
   /*
    *  mu = mean
    *  sigma = standard deviation
    */
   const x = Math.sqrt(-2.0 * Math.log($rand())) * Math.cos(Math.PI * 2 * $rand());

   return x * sigma + mu;
}

function $genExponential(lambda = 1) {
   /*
    *  exponential distribution function
    */
   return -Math.log(1.0 - $rand()) / lambda;
}

function $genUniform(lo, hi) {
   /*
    *  one draw on [lo, hi)
    */
   return $getRandNum(lo, hi);
}

function $genNormalDraw(mu, sigma) {
   /*
    *  one finite normal draw.
    *  $genNormal stays the raw Box-Muller step.
    */
   for (let attempt = 0; attempt < 4; attempt++) {
      const x = $genNormal(mu, sigma);
      if (Number.isFinite(x))
         return x;
   }
   throw new Error('normal draw was not finite');
}

function $genBimodal(mix, mu1, sigma1, mu2, sigma2) {
   /*
    *  one draw from a mixture of two normals.
    *  mix is the weight of the first normal.
    */
   return ($rand() < mix) ? $genNormalDraw(mu1, sigma1) : $genNormalDraw(mu2, sigma2);
}

function $placeOnWindow(distance, origin, lo, hi) {
   /*
    *  distance runs forward from lo, or back from hi when origin is "end".
    */
   return origin === 'end' ? hi - distance : lo + distance;
}

function $genTruncatedLomax(alpha, scale, span, origin, lo, hi) {
   /*
    *  Lomax (Pareto II) conditioned on [0, span].
    *  This is not $genRandIncPareto.
    *  An origin of "end" measures back from hi. Any other origin adds to lo.
    *  Omit origin to return the distance in [0, span].
    */
   const spanSurvival = Math.pow(1 + span / scale, -alpha);
   const survival = 1 - $rand() * (1 - (Number.isFinite(spanSurvival) ? spanSurvival : 0));
   let x = span;
   if (survival > 0) {
      x = scale * (Math.pow(survival, -1 / alpha) - 1);
      if (!(x > 0))
         x = 0;
      else if (!(x < span))
         x = span;
   }
   if (origin === undefined || origin === null)
      return x;
   return $placeOnWindow(x, origin, lo, hi);
}

function $genTruncatedExponential(lambda, span, origin, lo, hi) {
   /*
    *  exponential rate lambda, conditioned on [0, span].
    *  This is not $genExponential.
    *  An origin of "end" measures back from hi. Any other origin adds to lo.
    *  Omit origin to return the distance in [0, span].
    */
   const covered = -Math.expm1(-lambda * span);
   const portion = $rand() * covered;
   let x = span;
   if (portion < 1) {
      x = -Math.log1p(-portion) / lambda;
      if (!(x > 0))
         x = 0;
      else if (!(x < span))
         x = span;
   }
   if (origin === undefined || origin === null)
      return x;
   return $placeOnWindow(x, origin, lo, hi);
}

// One table per lambda. A later draw with the same rate reuses it.
const poissonSamplerCache = new Map();

function $poissonSampler(lambda) {
   /*
    *  whole-number Poisson sampler for one lambda.
    *  The table is the practical support: weights more than
    *  e^-40 below the mode are dropped. A huge mean uses the normal limit.
    */
   const rate = +lambda;
   if (!(rate > 0) || !Number.isFinite(rate))
      throw new Error('poisson lambda must be greater than 0');
   const cached = poissonSamplerCache.get(rate);
   if (cached)
      return cached;

   const sd = Math.sqrt(rate);
   let sampler;
   if (sd > 20000) {
      const lowK = Math.max(0, Math.floor(rate - 8 * sd));
      const highK = Math.ceil(rate + 8 * sd);
      sampler = {
         lowK,
         highK,
         draw() {
            const k = Math.round($genNormalDraw(rate, sd));
            return k > 0 ? k : 0;
         }
      };
   } else {
      const mode = Math.floor(rate);
      const logCut = -40;
      const right = [0];
      let logW = 0;
      let k = mode;
      while (right.length < 250000) {
         const next = logW + Math.log(rate) - Math.log(k + 1);
         if (!(next > logCut))
            break;
         logW = next;
         k++;
         right.push(logW);
      }
      const left = [];
      logW = 0;
      k = mode;
      while (k > 0 && left.length < 250000) {
         const next = logW + Math.log(k) - Math.log(rate);
         if (!(next > logCut))
            break;
         logW = next;
         k--;
         left.push(logW);
      }
      const below = left.length;
      const logWeights = left.reverse().concat(right);
      let sum = 0;
      const weights = logWeights.map(lw => {
         const w = Math.exp(lw);
         sum += w;
         return w;
      });
      const cdf = new Float64Array(weights.length);
      let acc = 0;
      for (let i = 0; i < weights.length; i++) {
         acc += weights[i] / sum;
         cdf[i] = acc;
      }
      cdf[cdf.length - 1] = 1;
      const lowK = mode - below;
      const highK = lowK + cdf.length - 1;
      sampler = {
         lowK,
         highK,
         draw() {
            const u = $rand();
            let lo = 0;
            let hi = cdf.length - 1;
            while (lo < hi) {
               const mid = (lo + hi) >> 1;
               if (u < cdf[mid])
                  hi = mid;
               else
                  lo = mid + 1;
            }
            return lowK + lo;
         }
      };
   }
   poissonSamplerCache.set(rate, sampler);
   return sampler;
}

function $genPoisson(lambda, origin, lo, hi) {
   /*
    *  one whole-number Poisson count.
    *  An origin of "end" counts back from hi. Any other origin adds the count to lo.
    *  Omit origin to return the count.
    */
   const k = $poissonSampler(lambda).draw();
   if (origin === undefined || origin === null)
      return k;
   return $placeOnWindow(k, origin, lo, hi);
}

function $ftoc(fahrenheit) {
   /*
    *  convert Fahrenheit to Celsius temparature unit
    */
   return (fahrenheit - 32) / 1.8;
}

function $ctof(celsius) {
   /*
    *  convert Celsius to Fahrenheit temparature unit
    */
   return celsius * 1.8 + 32;
}

function $ctok(celsius) {
   /*
    *  convert Celsius to Kelvin temparature unit
    */
   return celsius + K;
}

function $ktoc(kelvin) {
   /*
    *  convert Kelvin to Celsius temparature unit
    */
   return kelvin - K;
}

function $ftok(fahrenheit) {
   /*
    *  convert Fahrenheit to Kelvin temparature unit
    */
   return ((fahrenheit - 32) / 1.8) + K;
}

function $ktof(kelvin) {
   /*
    *  convert Kelvin to Fahrenheit temparature unit
    */
   return (kelvin - K) * 1.8 + 32;
}

function isUnauthorizedError(e) {
   if (!e) return false;
   if (e.codeName == 'Unauthorized') return true;
   if (+e.code === 13) return true; // Unauthorized
   const msg = e.errmsg || e.message || String(e);
   return /not authorized|unauthorized/i.test(msg);
}

function commandErrorMessage(e) {
   if (!e) return 'unknown error';
   return e.codeName || e.errmsg || e.message || String(e);
}

function dbStatsErrorStub(dbName, e) {
   return {
      "name": dbName,
      "collections": 0,
      "indexes": 0,
      "nindexes": 0,
      "views": 0,
      "nviews": 0,
      "namespaces": 0,
      "objects": 0,
      "orphans": 0,
      "dataSize": 0,
      "storageSize": 0,
      "indexSize": 0,
      "freeStorageSize": null,
      "indexFreeStorageSize": null,
      "totalIndexBytesReusable": null,
      "scaleFactor": 1,
      "fsUsedSize": null,
      "fsTotalSize": null,
      "statsError": commandErrorMessage(e),
      "unauthorized": isUnauthorizedError(e)
   };
}

function dbStatsCommandSpec(handle) {
   // MONGOSH-1108 (mongosh v1.2.0) & SERVER-62277 (mongod v5.0.6)
   return (serverVerOn(handle, '5.0.6') && shellVer(1.2))
      ? { "dbStats": 1, "freeStorage": 1, "scale": 1 }
      : { "dbStats": 1, "scale": 1 };
}

function statsScale(handle) {
   return (serverVerOn(handle, '5.0.6') && shellVer(1.2))
      ? { "freeStorage": 1, "scale": 1 } : 1;
}

function $stats(dbName, handle) {
   /*
    *  stats() wrapper (sync). Overlapped gathers use fetchDbStats.
    *  No database argument uses the shell db. A Database in the second
    *  argument is the client. for(handle).stats closes over that Database.
    */
   const target = databaseOf(handle);
   const name = (dbName == null) ? target.getName() : dbName;
   let stats;
   try {
      stats = target.getSiblingDB(name).stats(statsScale(target)); // max precision due to SERVER-69036
   } catch (e) {
      return dbStatsErrorStub(name, e);
   }
   return normalizeDbStatsDoc(stats, name, target);
}

function normalizeDbStatsDoc(stats, dbName, handle) {
   stats = stats || {};
   stats.name = dbName;
   delete stats.db;
   // Atlas M0/Flex hide WT free-space; a 0 here is not an empty free list.
   const hideFree = hidesDbStatsFreeStorage(handle);
   if (stats.hasOwnProperty('raw')) { // detect sharded db.stats()
      stats.collections = [];
      stats.views = [];
      stats.namespaces = [];
      stats.indexes = [];
      stats.nindexes = stats.indexes;
      let freeSum = 0, idxFreeSum = 0, sawFree = false, sawIdxFree = false;
      for (const shard in stats.raw) {
         if (stats.raw.hasOwnProperty(shard)) {
            stats.collections.push(+stats.raw[shard].collections);
            stats.views.push(+stats.raw[shard].views);
            stats.indexes.push(+stats.raw[shard].indexes);
            stats.namespaces.push(+stats.raw[shard].collections + +stats.raw[shard].views);
            if (typeof stats.raw[shard].freeStorageSize !== 'undefined') {
               freeSum += +stats.raw[shard].freeStorageSize;
               sawFree = true;
            }
            if (typeof stats.raw[shard].indexFreeStorageSize !== 'undefined') {
               idxFreeSum += +stats.raw[shard].indexFreeStorageSize;
               sawIdxFree = true;
            }
         }
      }
      stats.freeStorageSize = hideFree ? null : (sawFree ? freeSum : 0);
      stats.indexFreeStorageSize = hideFree ? null : (sawIdxFree ? idxFreeSum : 0);
      // Volume capacity is per mongod dbPath; mongos raw is not one filesystem.
      stats.fsUsedSize = null;
      stats.fsTotalSize = null;
   } else { // detect unsharded db.stats()
      stats.collections = +stats.collections;
      stats.indexes = +stats.indexes;
      stats.nindexes = stats.indexes;
      stats.views = +stats.views;
      stats.nviews = stats.views;
      stats.namespaces = stats.collections + stats.views;
      if (hideFree) {
         stats.freeStorageSize = null;
         stats.indexFreeStorageSize = null;
      } else {
         stats.freeStorageSize = (typeof stats.freeStorageSize === 'undefined') ? 0 : +stats.freeStorageSize;
         stats.indexFreeStorageSize = (typeof stats.indexFreeStorageSize === 'undefined') ? 0 : +stats.indexFreeStorageSize;
      }
   }

   stats.objects = +stats.objects;
   stats.dataSize = +stats.dataSize;
   stats.storageSize = +stats.storageSize;
   stats.indexSize = +stats.indexSize;
   stats.totalIndexBytesReusable = stats.indexFreeStorageSize;
   stats.scaleFactor = +stats.scaleFactor;
   if (!stats.hasOwnProperty('raw')) {
      stats.fsUsedSize = toNullableBytes(stats.fsUsedSize);
      stats.fsTotalSize = toNullableBytes(stats.fsTotalSize);
   }
   delete stats.fileSize;
   delete stats.totalSize;
   delete stats.totalFreeStorageSize;
   delete stats.numExtents;
   delete stats.$clusterTime;
   delete stats.operationTime;
   delete stats.ok;

   return stats;
}

let __collStatsOnMongos;

async function awaitPlain(value) {
   if (value && typeof value.then === 'function' && typeof value.close !== 'function') {
      return await value;
   }
   return value;
}

function shellServiceProvider(mongo) {
   /*
    *  Mongosh 0.8 (MONGOSH-591) stores the provider on __serviceProvider.
    *  _serviceProvider is a getter and throws while that field is null.
    *  Shells before that release keep a _serviceProvider field and have
    *  no double-underscore property. Read the field first so a missing
    *  provider stays null.
    */
   if (!mongo || (typeof mongo !== 'object' && typeof mongo !== 'function')) return null;
   if (mongo.__serviceProvider) return mongo.__serviceProvider;
   try {
      if (mongo._serviceProvider) return mongo._serviceProvider;
   } catch (_) { /* getter throws when this Mongo is not connected */ }
   return null;
}

function driverMongoClient(handle) {
   /*
    *  Node driver MongoClient for this Database.
    *  getRawClient() is the method since mongosh 1.6. The mongoClient
    *  field is the older public field and is still present in 2.14.
    *  Either provider spelling may hold them. A shell that moves both
    *  returns null, and driverCommand uses shell runCommand. That call
    *  is synchronous and does not overlap.
    */
   const mongo = handle && typeof handle.getMongo === 'function' && handle.getMongo();
   const provider = shellServiceProvider(mongo);
   if (!provider || (typeof provider !== 'object' && typeof provider !== 'function')) return null;
   try {
      if (typeof provider.getRawClient === 'function') {
         const raw = provider.getRawClient();
         if (raw && typeof raw.db === 'function') return raw;
      }
   } catch (_) { /* method missing or removed */ }
   const field = provider.mongoClient;
   if (field && typeof field.db === 'function') return field;
   return null;
}

function driverCommand(handle, command) {
   /*
    *  Shell Database.runCommand() returns the document on this turn, so
    *  awaitPlain cannot overlap it. MongoClient.command() is a native Promise.
    *  A direct connection keeps the client's own read preference so the
    *  pinned member stays the target. Any other client uses primary, which
    *  is what runCommand does when the call omits readPreference.
    */
   const client = driverMongoClient(handle);
   if (client && typeof client.db === 'function') {
      const direct = !!(client.options && client.options.directConnection);
      if (direct) return client.db(handle.getName()).command(command);
      return client.db(handle.getName()).command(command, { "readPreference": "primary" });
   }
   return handle.runCommand(command);
}

function driverListCollections(handle, filter, options) {
   /*
    *  Driver listCollections cursor, or null when mongoClient is missing.
    *  Same read-preference rule as driverCommand.
    */
   const client = driverMongoClient(handle);
   if (!client || typeof client.db !== 'function') return null;
   const dbh = client.db(handle.getName());
   if (typeof dbh.listCollections !== 'function') return null;
   const opts = Object.assign({}, options || {});
   const direct = !!(client.options && client.options.directConnection);
   if (!direct && opts.readPreference == null) opts.readPreference = 'primary';
   return dbh.listCollections(filter || {}, opts);
}

function driverAggregateCursor(handle, collName, pipeline, options) {
   /*
    *  Driver aggregate cursor, or null when the client is missing.
    *  No collection name is a database aggregate ($listCatalog).
    *  The caller's readPreference and readConcern stay. Shell aggregate
    *  sets promoteLongs false, and this cursor does too, so a size above
    *  2^53 stays a Long. A miss uses shell aggregate. That open does
    *  not overlap.
    */
   const client = driverMongoClient(handle);
   if (!client || typeof client.db !== 'function') return null;
   const dbh = client.db(handle.getName());
   const opts = Object.assign({
      "serializeFunctions": true,
      "promoteLongs": false
   }, options || {});
   if (collName == null) {
      if (typeof dbh.aggregate !== 'function') return null;
      return dbh.aggregate(pipeline, opts);
   }
   if (typeof dbh.collection !== 'function') return null;
   const coll = dbh.collection(String(collName));
   if (!coll || typeof coll.aggregate !== 'function') return null;
   return coll.aggregate(pipeline, opts);
}

async function fetchDbStats(dbName, handle) {
   /*
    *  Async $stats. driver command() + awaitPlain so mapPool overlaps.
    *  Same normalised document as $stats. $stats stays the sync helper.
    *  No database argument uses the shell db. A Database in the second
    *  argument is the client.
    */
   const target = databaseOf(handle);
   const name = (dbName == null) ? target.getName() : dbName;
   try {
      const stats = await awaitPlain(
         driverCommand(target.getSiblingDB(name), dbStatsCommandSpec(target))
      );
      return normalizeDbStatsDoc(stats, name, target);
   } catch (e) {
      return dbStatsErrorStub(name, e);
   }
}

async function fetchIndexSpecs(handle, collName) {
   /*
    *  Async listIndexes. Driver toArray() so the fallback overlaps.
    *  Shell getIndexes stays synchronous. No multikey flag on this path.
    *  handle is the Database that owns the collection.
    */
   const target = databaseOf(handle);
   const client = driverMongoClient(target);
   if (client && typeof client.db === 'function') {
      const cursor = client.db(target.getName()).collection(String(collName)).listIndexes();
      return drainAggCursor(cursor);
   }
   let raw = target.getCollection(String(collName)).getIndexes();
   if (raw && typeof raw.then === 'function') raw = await raw;
   return Array.isArray(raw) ? raw : [];
}

async function fetchCollectionInfos(dbName, filter = {}, options, handle) {
   /*
    *  Async getCollectionInfos. Driver listCollections().toArray() so
    *  mapPool overlaps. Shell getCollectionInfos is synchronous. Defaults
    *  match dbstats: nameOnly + authorizedCollections. Do not await the
    *  live cursor (thenable drains); drainAggCursor uses toArray().
    *  No database argument uses the shell db. A Database in the fourth
    *  argument is the client. for(handle).collections closes over it.
    */
   const target = databaseOf(handle);
   const name = (dbName == null) ? target.getName() : dbName;
   const collHandle = target.getSiblingDB(name);
   const opts = Object.assign({
      "nameOnly": true,
      "authorizedCollections": true
   }, options || {});
   const spec = (filter == null) ? {} : filter;
   const cursor = driverListCollections(collHandle, spec, opts);
   if (cursor) return drainAggCursor(cursor);
   let infos = collHandle.getCollectionInfos(spec, opts);
   infos = await awaitPlain(infos);
   return Array.isArray(infos) ? infos : [];
}

async function collStatsOnMongos(handle) {
   /*
    *  Shell calls share one flag so a member swap can clear it.
    *  A Database argument reads that client's snapshot and leaves the flag.
    */
   if (handle && typeof handle.adminCommand === 'function') return isShardedOn(handle);
   if (__collStatsOnMongos != null) return __collStatsOnMongos;
   __collStatsOnMongos = !!(await awaitPlain(isSharded()));
   return __collStatsOnMongos;
}

async function configFindOne(collName, filter, handle) {
   const target = databaseOf(handle);
   return awaitPlain(target.getSiblingDB('config').getCollection(collName).findOne(filter));
}

async function configDistinct(collName, field, filter, handle) {
   const target = databaseOf(handle);
   return awaitPlain(target.getSiblingDB('config').getCollection(collName).distinct(field, filter));
}

async function shardsFromConfigNs(ns, handle) {
   const collDoc = await configFindOne('collections', {
      "$or": [{ "_id": ns }, { "ns": ns }],
      "dropped": { "$ne": true }
   }, handle);
   if (!collDoc) return [];
   const chunkFilter = collDoc.uuid ? { "uuid": collDoc.uuid } : { "ns": ns };
   const shards = await configDistinct('chunks', 'shard', chunkFilter, handle);
   return Array.isArray(shards) ? shards.filter(s => typeof s === 'string' && s.length) : [];
}

async function collectionOwningShardIds(dbName, collName, cache, handle) {
   /*
    *  Shards that own this NS. A non-empty catalogShards seed already in
    *  the cache wins. Otherwise config.chunks (uuid/ns), timeseries buckets,
    *  then the database primary. cache is the gather Map (one materialize
    *  or one fetchAllStats). No cache means no remembered owners.
    *  null ids = unknown placement (skip the incomplete mark).
    */
   const ns = `${dbName}.${collName}`;
   const useCache = cache instanceof Map;
   if (useCache && cache.has(ns)) return cache.get(ns);
   let ids = null;
   try {
      ids = await shardsFromConfigNs(ns, handle);
      if (!ids.length && collName && !String(collName).startsWith('system.buckets.')) {
         ids = await shardsFromConfigNs(`${dbName}.system.buckets.${collName}`, handle);
      }
      if (!ids.length) {
         const dbDoc = await configFindOne('databases', { "_id": dbName }, handle);
         if (dbDoc && typeof dbDoc.primary === 'string' && dbDoc.primary) ids = [dbDoc.primary];
      }
      if (!ids.length) ids = null;
   } catch (_) {
      ids = null;
   }
   if (useCache) cache.set(ns, ids);
   return ids;
}

async function markPartialShardStats(doc, dbName, collName, cache, handle) {
   /*
    *  $group only sees shards that returned. Compare that set to the
    *  collection's owning shards, not cluster-wide listShards — a NS on a
    *  subset of shards is complete when every owner returned. Unknown
    *  placement skips this mark.
    */
   if (!doc || doc.statsError) return doc;
   const ids = Array.isArray(doc.shards)
      ? [...new Set(doc.shards.filter(s => typeof s === 'string' && s.length))]
      : [];
   if (ids.length && await collStatsOnMongos(handle)) {
      const owning = await collectionOwningShardIds(dbName, collName, cache, handle);
      if (Array.isArray(owning) && owning.length) {
         const got = new Set(ids);
         if (owning.some(id => !got.has(id))) {
            doc.freeStorageComplete = false;
            doc.totalIndexBytesReusableComplete = false;
            doc.statsIncomplete = true;
         }
      }
   }
   if (doc.totalIndexBytesReusableComplete === false && Array.isArray(doc.indexes)) {
      doc.indexes.forEach(idx => {
         if (idx) idx.freeStorageComplete = false;
      });
   }
   return doc;
}

async function drainAggCursor(cursor) {
   /*
    *  Drain an aggregation to an array. Do not await a live cursor (thenable
    *  drains). Driver _cursor.toArray() is a native Promise so mapPool overlaps.
    *  Shell toArray() is rewriter-unwrapped to an array.
    */
   if (cursor && typeof cursor.then === 'function' && typeof cursor.close !== 'function') {
      cursor = await cursor;
   }
   if (!cursor) return [];
   const driverToArray = cursor._cursor && cursor._cursor.toArray;
   let docs = (typeof driverToArray === 'function')
      ? driverToArray.call(cursor._cursor)
      : (typeof cursor.toArray === 'function')
         ? cursor.toArray()
         : cursor;
   if (docs && typeof docs.then === 'function') docs = await docs;
   if (Array.isArray(docs)) return docs;
   return docs == null ? [] : [docs];
}

function catalogAggOptions(comment, handle) {
   /*
    *  Shell listings keep the global readPref. A Database uses that
    *  client's hello.
    */
   return {
      "cursor": { "batchSize": 1000 },
      "readConcern": { "level": "local" },
      "readPreference": commandReadPreference(handle),
      "comment": comment || `run by ${__lib.name} catalog listing`
   };
}

function catalogEntryDb(doc = {}) {
   if (doc.db != null && String(doc.db).length) return String(doc.db);
   const ns = (doc.ns != null) ? String(doc.ns)
      : (doc.md && doc.md.ns != null) ? String(doc.md.ns)
         : '';
   const dot = ns.indexOf('.');
   return dot >= 0 ? ns.slice(0, dot) : '';
}

function catalogEntryName(doc = {}) {
   if (doc.name != null && String(doc.name).length) return String(doc.name);
   const ns = (doc.ns != null) ? String(doc.ns)
      : (doc.md && doc.md.ns != null) ? String(doc.md.ns)
         : '';
   const dbName = catalogEntryDb(doc);
   if (dbName && ns.startsWith(`${dbName}.`)) return ns.slice(dbName.length + 1);
   const dot = ns.indexOf('.');
   return dot >= 0 ? ns.slice(dot + 1) : ns;
}

function catalogEntryType(doc = {}) {
   /*
    *  listCollections / $listClusterCatalog: type collection|view|timeseries.
    *  $listCatalog: type, or viewOn, or md.options.timeseries.
    */
   const options = (doc.options && typeof doc.options === 'object') ? doc.options
      : (doc.md && doc.md.options && typeof doc.md.options === 'object') ? doc.md.options
         : {};
   if (options.timeseries) return 'timeseries';
   if (doc.viewOn != null || (doc.md && doc.md.viewOn != null) || options.viewOn != null) {
      return 'view';
   }
   const explicit = doc.type != null ? String(doc.type) : '';
   if (explicit === 'view' || explicit === 'timeseries' || explicit === 'collection') return explicit;
   return 'collection';
}

function catalogOwnerShards(doc = {}) {
   /*
    *  $listClusterCatalog shards:true returns string shard ids.
    *  Absent field stays off the entry. An array is kept, including empty.
    */
   if (!Array.isArray(doc.shards)) return null;
   const ids = [];
   const seen = new Set();
   for (const id of doc.shards) {
      if (typeof id !== 'string' || !id.length || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
   }
   return ids;
}

function normalizeCatalogEntry(doc = {}) {
   const dbName = catalogEntryDb(doc);
   const name = catalogEntryName(doc);
   if (!dbName || !name) return null;
   const entry = {
      "db": dbName,
      "name": name,
      "type": catalogEntryType(doc)
   };
   const shards = catalogOwnerShards(doc);
   if (shards) entry.shards = shards;
   return entry;
}

function dedupeCatalogEntries(entries = []) {
   const seen = new Map();
   for (const e of entries) {
      if (!e || !e.db || !e.name) continue;
      const k = `${e.db}\0${e.name}`;
      if (!seen.has(k)) seen.set(k, e);
   }
   return [...seen.values()];
}

function indexCatalogByDb(entries = []) {
   const byDb = Object.create(null);
   for (const e of entries) {
      if (!e || !e.db) continue;
      if (!byDb[e.db]) byDb[e.db] = [];
      byDb[e.db].push(e);
   }
   return byDb;
}

function normalizeCatalogMode(mode) {
   const s = String(mode == null ? 'auto' : mode).toLowerCase().replace(/^\$/, '');
   if (s === 'legacy' || s === 'listcollections' || s === 'getcollectioninfos') return 'legacy';
   if (s === 'listcatalog') return 'listCatalog';
   if (s === 'listclustercatalog') return 'listClusterCatalog';
   return 'auto';
}

function catalogSnapshotResult(builder, entries = [], fallback = false, fallbackError = null) {
   return {
      "builder": builder,
      "fallback": fallback === true,
      "fallbackError": fallbackError || null,
      "entries": entries,
      "byDb": indexCatalogByDb(entries)
   };
}

async function $listCatalog(handle) {
   /*
    *  Collectionless $listCatalog on admin (6.0+). Best-effort; authz may deny.
    *  Returns normalised { db, name, type } rows, deduped by db+name.
    *  No argument uses the shell client. A Database argument lists that
    *  client. for(handle).listCatalog closes over it.
    */
   const pipeline = [
      { "$listCatalog": {} },
      {
         "$project": {
            "db": 1,
            "name": 1,
            "type": 1,
            "ns": 1,
            "viewOn": 1,
            "md.options.timeseries": 1,
            "md.viewOn": 1,
            "options.timeseries": 1,
            "options.viewOn": 1
         }
      }
   ];
   const target = databaseOf(handle);
   const admin = target.getSiblingDB('admin');
   const aggOptions = catalogAggOptions(
      `run by ${__lib.name} $listCatalog`, handle
   );
   const docs = await drainAggCursor(
      driverAggregateCursor(admin, null, pipeline, aggOptions)
         || admin.aggregate(pipeline, aggOptions)
   );
   return dedupeCatalogEntries(docs.map(normalizeCatalogEntry).filter(Boolean));
}

async function $listClusterCatalog({ shards = false } = {}, handle) {
   /*
    *  $listClusterCatalog on admin (8.0.10+). Unsupported/unstable; optional
    *  cluster-wide fast path. First stage; admin = all collections.
    *  shards:true adds the per-namespace owner list. Omit it otherwise.
    *  The second argument is an optional Database. Omitted, the stage runs
    *  on the shell client. for(handle).catalog closes over it.
    */
   const spec = {};
   if (shards) spec.shards = true;
   const project = {
      "ns": 1,
      "db": 1,
      "type": 1,
      "name": 1,
      "viewOn": 1,
      "options.timeseries": 1,
      "options.viewOn": 1
   };
   if (shards) project.shards = 1;
   const pipeline = [
      { "$listClusterCatalog": spec },
      { "$project": project }
   ];
   const target = databaseOf(handle);
   const admin = target.getSiblingDB('admin');
   const aggOptions = catalogAggOptions(
      `run by ${__lib.name} $listClusterCatalog`, handle
   );
   const docs = await drainAggCursor(
      driverAggregateCursor(admin, null, pipeline, aggOptions)
         || admin.aggregate(pipeline, aggOptions)
   );
   return dedupeCatalogEntries(docs.map(normalizeCatalogEntry).filter(Boolean));
}

async function listCatalogSnapshot(mode = 'auto', opts = {}, handle) {
   /*
    *  Whole-cluster namespace listing.
    *  mode: auto | legacy | listCatalog | listClusterCatalog.
    *  auto: mongos && 8.0.10+ → $listClusterCatalog; else 6.0+ → $listCatalog;
    *  else legacy. On stage failure / authz, builder is legacy and entries empty
    *  (caller lists per DB with fetchCollectionInfos).
    *  opts.shards asks $listClusterCatalog for owners. The caller sets it
    *  only when those ids will be consumed. opts.skipCluster skips the stage
    *  when connectionStatus already lacks clusterMonitor.
    *  No Database argument uses the shell client. A Database in the third
    *  argument is the client. for(handle).catalog closes over it.
    */
   const requested = normalizeCatalogMode(mode);
   const wantShards = !!(opts && opts.shards);
   const skipCluster = !!(opts && opts.skipCluster);
   // auto still tries $listCatalog / $listClusterCatalog on shared-tier.
   // Atlas M0 denies with AtlasError 8000 today; a later allow surfaces
   // the stage. catalog:legacy is the operator A/B that skips the try.
   if (requested === 'legacy') {
      return catalogSnapshotResult('legacy', [], false);
   }
   if (skipCluster && requested === 'listClusterCatalog') {
      return catalogSnapshotResult('legacy', [], true, 'connectionStatus lacks clusterMonitor');
   }

   const bound = handle && typeof handle.adminCommand === 'function';
   const sharded = bound ? isShardedOn(handle) : isSharded();
   const verAt = (ver) => bound ? serverVerOn(handle, ver) : serverVer(ver);
   const tryCluster = !skipCluster && (
      requested === 'listClusterCatalog'
      || (requested === 'auto' && sharded && verAt('8.0.10'))
   );
   const tryList = requested === 'listCatalog' || requested === 'auto';

   if (tryCluster) {
      try {
         if (!verAt('8.0.10')) throw new Error('requires MongoDB 8.0.10+');
         const entries = await $listClusterCatalog({ "shards": wantShards }, handle);
         return catalogSnapshotResult('listClusterCatalog', entries, false);
      } catch (e) {
         if (requested === 'listClusterCatalog') {
            return catalogSnapshotResult('legacy', [], true, commandErrorMessage(e));
         }
      }
   }

   if (tryList && verAt(6.0)) {
      try {
         const entries = await $listCatalog(handle);
         return catalogSnapshotResult('listCatalog', entries, false);
      } catch (e) {
         return catalogSnapshotResult('legacy', [], true, commandErrorMessage(e));
      }
   }

   if (requested === 'listCatalog') {
      return catalogSnapshotResult('legacy', [], true, 'requires MongoDB 6.0+');
   }

   return catalogSnapshotResult('legacy', [], false);
}

function commandReadPreference(handle) {
   /*
    *  Shell commands keep the global readPref when a script set one.
    *  A Database argument uses that client's hello and leaves readPref.
    */
   const bound = handle && typeof handle.adminCommand === 'function';
   if (!bound && typeof readPref !== 'undefined') return readPref;
   const helloDoc = bound ? helloOn(handle) : hello();
   return helloDoc.secondary ? 'secondaryPreferred' : 'primaryPreferred';
}

function collStatsReadPreference(handle) {
   return commandReadPreference(handle);
}

async function $collStats(dbName, collName = '', owningShardCache = null, handle) {
   /*
    *  $collStats wrapper. Always a Promise — await the call.
    *  Live aggregate cursors are thenable; awaiting the cursor drains it.
    *  The open is driver aggregate(). The caller's read preference stays.
    *  Drain via drainAggCursor. A miss uses shell aggregate().
    *  Per-index shard merge: the first row is renamed to storageSize /
    *  freeStorageSize; later shards must sum those renamed fields. Summing
    *  "file size in bytes" on the accumulator keeps only the last shard.
    *  No database argument uses the shell db. A Database in the fourth
    *  argument is the client. for(handle).collStats closes over that Database.
    */
   const target = databaseOf(handle);
   const name = (dbName == null) ? target.getName() : dbName;
   const namespace = target.getSiblingDB(name).getCollection(collName);
   const options = {
      "allowDiskUse": true,
      "cursor": { "batchSize": 1 }, // eliminates getMore roundtrip, we expect only a single document
      "readConcern": { "level": "local" },
      "readPreference": collStatsReadPreference(handle),
      "comment": `run by ${__lib.name} sharding compatible $collStats wrapper`
   };
   const pipeline = [
      { "$collStats": { "storageStats": { "scale": 1, "freeStorage": 1 } } },
      {
         "$set": {
            "storageStats.wiredTiger.creationStrings": {
               "$arrayElemAt": [{
                  "$regexFindAll": {
                     "input": { "$ifNull": ["$storageStats.wiredTiger.creationString", ""] },
                     "regex": /block_compressor=(\w+).+internal_page_max=(\d+).+leaf_page_max=(\d+)/
                  }
               },
                  0
               ]
            },
            "storageStats.indexStats": { "$objectToArray": { "$ifNull": ["$storageStats.indexDetails", {}] } }
         }
      },
      {
         "$set": {
            "storageStats.wiredTiger.compressor": {
               "$ifNull": [{ "$arrayElemAt": ["$storageStats.wiredTiger.creationStrings.captures", 0] }, "undef"]
            },
            "storageStats.wiredTiger.internalPageSize": {
               "$multiply": [
                  {
                     "$toInt": {
                        "$ifNull": [{ "$arrayElemAt": ["$storageStats.wiredTiger.creationStrings.captures", 1] }, 4]
                     }
                  }, 1024
               ]
            },
            "storageStats.wiredTiger.dataPageSize": {
               "$multiply": [
                  {
                     "$toInt": {
                        "$ifNull": [{ "$arrayElemAt": ["$storageStats.wiredTiger.creationStrings.captures", 2] }, 32]
                     }
                  }, 1024
               ]
            },
            // WT block-manager present (even with reuse omitted as 0) is a real measurement.
            // db.stats() on Atlas M0/Flex still hides free-space; collection WT may report reuse.
            // Missing block-manager is unavailable unless official freeStorageSize > 0.
            "storageStats.reuseKnown": {
               "$or": [
                  { "$ne": [{ "$type": "$storageStats.wiredTiger.block-manager" }, "missing"] },
                  { "$gt": [{ "$ifNull": ["$storageStats.freeStorageSize", 0] }, 0] }
               ]
            },
            "storageStats.reuseBytes": {
               "$cond": [
                  { "$ne": [{ "$type": "$storageStats.wiredTiger.block-manager.file bytes available for reuse" }, "missing"] },
                  "$storageStats.wiredTiger.block-manager.file bytes available for reuse",
                  {
                     "$cond": [
                        { "$ne": [{ "$type": "$storageStats.wiredTiger.block-manager" }, "missing"] },
                        0,
                        {
                           "$cond": [
                              { "$gt": [{ "$ifNull": ["$storageStats.freeStorageSize", 0] }, 0] },
                              "$storageStats.freeStorageSize",
                              null
                           ]
                        }
                     ]
                  }
               ]
            },
            "storageStats.indexes": {
               "$map": {
                  "input": "$storageStats.indexStats",
                  "as": "indexes",
                  "in": {
                     "$arrayToObject": [[
                        { "k": "name", "v": "$$indexes.k" },
                        { "k": "uri", "v": { "$ifNull": ["$$indexes.v.uri", "statistics:table:index-0-0000000000000000000"] } },
                        { "k": "file size in bytes", "v": { "$ifNull": ["$$indexes.v.block-manager.file size in bytes", 0] } },
                        {
                           "k": "file bytes available for reuse", "v": {
                              "$cond": [
                                 { "$ne": [{ "$type": "$$indexes.v.block-manager.file bytes available for reuse" }, "missing"] },
                                 "$$indexes.v.block-manager.file bytes available for reuse",
                                 {
                                    "$cond": [
                                       { "$ne": [{ "$type": "$$indexes.v.block-manager" }, "missing"] },
                                       0,
                                       null
                                    ]
                                 }
                              ]
                           }
                        },
                        { "k": "file allocation unit size", "v": { "$ifNull": ["$$indexes.v.block-manager.file allocation unit size", WIREDTIGER_MIN_ALLOC_SIZE] } }
                     ]]
                  }
               }
            },
            "storageStats.indexDetails.file size in bytes": {
               "$reduce": {
                  "input": "$storageStats.indexStats",
                  "initialValue": 0,
                  "in": { "$sum": ["$$value", { "$ifNull": ["$$this.v.block-manager.file size in bytes", 0] }] }
               }
            },
            "storageStats.indexDetails.file bytes available for reuse": {
               "$reduce": {
                  "input": "$storageStats.indexStats",
                  "initialValue": 0,
                  "in": { "$sum": ["$$value", { "$ifNull": ["$$this.v.block-manager.file bytes available for reuse", 0] }] }
               }
            },
            "storageStats.indexDetails.reuseKnown": {
               "$cond": [
                  { "$eq": [{ "$size": { "$ifNull": ["$storageStats.indexStats", []] } }, 0] },
                  { "$eq": [{ "$ifNull": ["$storageStats.nindexes", 0] }, 0] },
                  {
                     "$reduce": {
                        "input": "$storageStats.indexStats",
                        "initialValue": true,
                        "in": { "$and": ["$$value", { "$ne": [{ "$type": "$$this.v.block-manager" }, "missing"] }] }
                     }
                  }
               ]
            }
         }
      },
      // Sum known-shard reuse as a lower bound; complete iff every returned node is known.
      {
         "$group": {
            "_id": null,
            "name": { "$push": "$ns" },
            "nodes": { "$sum": 1 },
            "shards": { "$push": "$shard" },
            "dataSize": { "$sum": "$storageStats.size" },
            "objects": { "$sum": "$storageStats.count" },
            "avgObjSize": { "$avg": "$storageStats.avgObjSize" },
            "orphans": { "$sum": "$storageStats.numOrphanDocs" }, // Available starting in MongoDB 6.0
            "storageSize": { "$sum": "$storageStats.storageSize" },
            "freeStorageSize": { "$sum": { "$cond": ["$storageStats.reuseKnown", { "$ifNull": ["$storageStats.reuseBytes", 0] }, 0] } },
            "freeStorageKnownCount": { "$sum": { "$cond": ["$storageStats.reuseKnown", 1, 0] } },
            "compressor": { "$push": "$storageStats.wiredTiger.compressor" },
            "internalPageSize": { "$push": "$storageStats.wiredTiger.internalPageSize" },
            "dataPageSize": { "$push": "$storageStats.wiredTiger.dataPageSize" },
            "uri": { "$push": "$storageStats.wiredTiger.uri" },
            "file allocation unit size": { "$push": { "$ifNull": ["$storageStats.wiredTiger.block-manager.file allocation unit size", "$storageStats.wiredTiger.internalPageSize"] } },
            "file bytes available for reuse": { "$push": "$storageStats.reuseBytes" },
            "file size in bytes": { "$push": { "$ifNull": ["$storageStats.wiredTiger.block-manager.file size in bytes", { "$sum": "$storageStats.storageSize" }] } },
            "nindexes": { "$sum": "$storageStats.nindexes" },
            "indexes": { "$push": "$storageStats.indexes" },
            "indexes size in bytes": { "$sum": "$storageStats.indexDetails.file size in bytes" },
            "indexes bytes available for reuse": { "$sum": { "$cond": ["$storageStats.indexDetails.reuseKnown", { "$ifNull": ["$storageStats.indexDetails.file bytes available for reuse", 0] }, 0] } },
            "indexReuseKnownCount": { "$sum": { "$cond": ["$storageStats.indexDetails.reuseKnown", 1, 0] } }
         }
      },
      {
         "$set": {
            "name": {
               "$regexFind": {
                  "input": { "$arrayElemAt": ["$name", 0] },
                  "regex": /^[^.]+\.(.+)$/
               }
            },
            "wiredTiger": {
               "block-manager": {
                  "file size in bytes": "$file size in bytes",
                  "file bytes available for reuse": "$file bytes available for reuse",
                  "file allocation unit size": "$file allocation unit size"
               },
               "compressor": "$compressor",
               "dataPageSize": "$dataPageSize",
               "internalPageSize": "$internalPageSize",
               "uri": "$uri",
               "indexes": "$indexes"
            },
            "totalIndexSize": "$indexes size in bytes",
            "totalIndexBytesReusable": {
               "$cond": [{ "$gt": ["$indexReuseKnownCount", 0] }, "$indexes bytes available for reuse", null]
            },
            "totalIndexBytesReusableComplete": {
               "$and": [
                  { "$gt": ["$indexReuseKnownCount", 0] },
                  { "$eq": ["$indexReuseKnownCount", "$nodes"] }
               ]
            },
            "freeStorageSize": {
               "$cond": [{ "$gt": ["$freeStorageKnownCount", 0] }, "$freeStorageSize", null]
            },
            "freeStorageComplete": {
               "$and": [
                  { "$gt": ["$freeStorageKnownCount", 0] },
                  { "$eq": ["$freeStorageKnownCount", "$nodes"] }
               ]
            }
         }
      },
      {
         "$set": {
            "name": { "$arrayElemAt": ["$name.captures", 0] },
            "dataPageSize": {
               "$reduce": {
                  "input": "$wiredTiger.dataPageSize",
                  "initialValue": { "$arrayElemAt": ["$wiredTiger.dataPageSize", 0] },
                  "in": { "$cond": [{ "$eq": ["$$value", "$$this"] }, "$$value", "mixed"] }
               }
            },
            "compressor": {
               "$reduce": {
                  "input": "$wiredTiger.compressor",
                  "initialValue": { "$arrayElemAt": ["$wiredTiger.compressor", 0] },
                  "in": { "$cond": [{ "$eq": ["$$value", "$$this"] }, "$$value", "mixed"] }
               }
            },
            "internalPageSize": {
               "$reduce": {
                  "input": "$wiredTiger.internalPageSize",
                  "initialValue": { "$arrayElemAt": ["$wiredTiger.internalPageSize", 0] },
                  "in": { "$cond": [{ "$eq": ["$$value", "$$this"] }, "$$value", "mixed"] }
               }
            },
            "indexes": {
               "$reduce": {
                  "input": {
                     "$reverseArray": {
                        "$reduce": {
                           "input": {
                              "$reduce": {
                                 "input": "$indexes",
                                 "initialValue": [],
                                 "in": { "$concatArrays": ["$$value", "$$this"] }
                              }
                           },
                           "initialValue": [],
                           "in": {
                              "$let": {
                                 "vars": {
                                    "sorted": {
                                       "$filter": {
                                          "input": "$$value",
                                          "as": "idx",
                                          "cond": { "$lt": ["$$this", "$$idx"] }
                                       }
                                    }
                                 },
                                 "in": {
                                    "$concatArrays": [
                                       "$$sorted",
                                       ["$$this"],
                                       { "$setDifference": ["$$value", "$$sorted"] }
                                    ]
                                 }
                              }
                           }
                        }
                     }
                  },
                  "initialValue": [],
                  "in": {
                     "$cond": {
                        "if": {
                           "$eq": [
                              { "$arrayElemAt": ["$$value.name", -1] },
                              "$$this.name"
                           ]
                        },
                        "then": {
                           "$concatArrays": [
                              {
                                 "$slice": [
                                    "$$value",
                                    { "$subtract": [{ "$size": "$$value" }, 1] }
                                 ]
                              },
                              [{
                                 "name": "$$this.name",
                                 // Accumulated rows are renamed to storageSize; looking up
                                 // "file size in bytes" here kept only the last shard's size.
                                 "storageSize": {
                                    "$sum": [
                                       {
                                          "$ifNull": [
                                             { "$arrayElemAt": ["$$value.storageSize", -1] },
                                             { "$arrayElemAt": ["$$value.file size in bytes", -1] }
                                          ]
                                       },
                                       { "$ifNull": ["$$this.file size in bytes", "$$this.storageSize"] }
                                    ]
                                 },
                                 "freeStorageSize": {
                                    "$let": {
                                       "vars": {
                                          "prev": { "$ifNull": [{ "$arrayElemAt": ["$$value.freeStorageSize", -1] }, { "$arrayElemAt": ["$$value.file bytes available for reuse", -1] }] },
                                          "cur": "$$this.file bytes available for reuse"
                                       },
                                       "in": {
                                          "$cond": [
                                             { "$and": [{ "$eq": ["$$prev", null] }, { "$eq": ["$$cur", null] }] },
                                             null,
                                             {
                                                "$sum": [
                                                   { "$ifNull": ["$$prev", 0] },
                                                   { "$ifNull": ["$$cur", 0] }
                                                ]
                                             }
                                          ]
                                       }
                                    }
                                 }
                              }]]
                        },
                        "else": {
                           "$concatArrays": [
                              "$$value",
                              [{
                                 "name": "$$this.name",
                                 "storageSize": "$$this.file size in bytes",
                                 "freeStorageSize": "$$this.file bytes available for reuse"
                              }]]
                        }
                     }
                  }
               }
            }
         }
      },
      {
         "$unset": [
            "_id",
            "file allocation unit size",
            "file size in bytes",
            "file bytes available for reuse",
            "indexes.file allocation unit size",
            "indexes.uri",
            "indexes bytes available for reuse",
            "indexes size in bytes",
            "uri",
            "wiredTiger",
            "freeStorageKnownCount",
            "indexReuseKnownCount"
         ]
      }
   ];
   let results;

   function collStatsStub(tag, e) {
      /*
       *  Keep collName so printers are not blank when CollectionStats gets defaults.
       *  (unauthorized) = authz; (unavailable) = any other collStats failure.
       */
      return {
         "name": `${collName} (${tag})`,
         "nodes": 0,
         "shards": [],
         "dataSize": 0,
         "objects": 0,
         "avgObjSize": 0,
         "orphans": 0,
         "storageSize": 0,
         "freeStorageSize": null,
         "compressor": "",
         "internalPageSize": 0,
         "dataPageSize": 0,
         "nindexes": 0,
         "indexes": [],
         "totalIndexSize": 0,
         "totalIndexBytesReusable": null,
         "freeStorageComplete": false,
         "totalIndexBytesReusableComplete": false,
         "statsError": commandErrorMessage(e)
      };
   }

   try {
      const dbHandle = target.getSiblingDB(name);
      const docs = await drainAggCursor(
         driverAggregateCursor(dbHandle, collName, pipeline, options)
            || namespace.aggregate(pipeline, options)
      );
      results = docs[0];
      results = await markPartialShardStats(results, name, collName, owningShardCache, handle);
   } catch (e) {
      results = collStatsStub(isUnauthorizedError(e) ? 'unauthorized' : 'unavailable', e);
   }

   return results;
}

// Export for Node.js/mongosh require() usage
// exports are broken in mongosh, they initialise into a different context where the db global is not available
// we may still consider this to limited modules/helpers that don't interoperate with shell/REPL globals
// if (typeof module !== 'undefined' && module.exports) {
//    module.exports = {
//       __lib,
//       isMongosh,
//       ansiTags,
//       // Add other functions and variables as needed
//       bsonMax: (typeof bsonMax !== 'undefined') ? bsonMax : undefined,
//       maxWriteBatchSize: (typeof maxWriteBatchSize !== 'undefined') ? maxWriteBatchSize : undefined,
//       idiomas: (typeof idiomas !== 'undefined') ? idiomas : undefined, // assigned by fuzzer-lib.js
//       pid: (typeof pid !== 'undefined') ? pid : undefined,
//       nonce: (typeof nonce !== 'undefined') ? nonce : undefined
//    };
// }

// EOF
