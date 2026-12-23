// SPDX-License-Identifier: MIT
(async() => {
   /*
    *  Name: "discovery.js"
    *  Version: "0.4.0"
    *  Description: "Topology discovery and a named per-member command"
    *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
    *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
    *  Guide: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/mongosh-scripting-guide.md"
    *  Roadmap: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/ROADMAP.md" (required context)
    *
    *  Legacy archive line: v0.2.1 is the snapshot for this script. mongosh-only
    *  (async IIFE, named capture groups; incompatible with legacy mongo). Still
    *  the demarked version for the whole-tree freeze. Further feature work
    *  (for(db), script commands, standalone/LB/arbiters, pool/jitter/cancel)
    *  targets mongosh; see ROADMAP.md → Legacy mongo shell retirement.
    *
    *  Notes:
    *  - mongosh only. Do not top-level-await this IIFE.
    *  - do not strip (?<setName>)/(?<seedList>) for mongo — freeze is mongosh-only
    *  - support for async required to parallelise and access the topology with auth
    *  - only supports driver URI parameters, some driver options may not be supported
    *  - WARNING: debugging may leak credentials
    *
    *  0.4.0 loads mdblib.js. A function command is fn(db, session).
    *  session is mdblib.for(db): hello, name, and snapshot for the pinned
    *  member. Named stubs stay fn(db). The hello warning uses
    *  session.hello(true) and stores that hello on the member's slot.
    *  A script that reads free db still runs under the global swap.
    *  load() of autoCompact.js stays TBA.
    *  0.3.3 accepts a function as `command`. Discovery calls it with the
    *  pinned db, one member at a time. Use that argument. A named function
    *  is reported under its name. An anonymous function is reported as
    *  function. A value that is neither a name nor a function throws
    *  before the walk. A function that loads a library, or closes over
    *  the shell db, still waits on for(db).
    *  0.3.2 selects the per-member job with `command`. The default is
    *  memberHello. --eval 'var command = "whatsmyuri"'. The other names
    *  call the in-file stubs. autoCompact and compact do not load those
    *  scripts. An unknown name throws before the walk.
    *  0.3.1 walks topology.members serially, direct to each mongod,
    *  secondaries and hidden members first. The example job is
    *  memberHello.js: a hello identity, no topology walk. The member
    *  result is { ok, host, role, name, payload, warnings, error }.
    *  0.3.0 loaded dbstats.js on each host. That contract carries its own
    *  topology walk.
    *
    *  TBA:
    *  - load() of a real script such as autoCompact.js. mdblib.for(handle)
    *    covers hello, name, and snapshot. A loaded script that reads free
    *    db still runs under the global swap.
    *  - Add standalone host discovery
    *  - Add LoadBalanced topology type
    *  - Add support for arbiters as targets
    *  - Execute shards in parallel, serial per shard
    *  - Execute tasks in a limited pool
    *  - Add jitter/variance to task execution (random delays)
    *  - Add task cancellation if connection times out
    *  - Add option to target replSet primary or secondaries only
    *  - Add option to include arbiters
    *  - Add load monitoring metrics
    */

   // Usage: mongosh [connection options] [--quiet] [-f|--file] </path/to/>discovery.js

   // Example: mongosh --host "replset/localhost" discovery.js

   // Example: mongosh --host "replset/localhost" --eval 'var command = "whatsmyuri"' discovery.js

   // Example: mongosh --host "replset/localhost" --eval 'var command = function ping(db) { return db.adminCommand({ ping: 1 }); }' discovery.js

   // Example: mongosh --host "replset/localhost" --eval 'var command = function member(db, session) { return session.snapshot(); }' discovery.js

   if (typeof __lib === 'undefined') {
      /*
       *  Load mdblib.js so the walk can call mdblib.for(db).
       */
      let __lib = { "name": "mdblib.js", "paths": null, "path": null };
      __lib.paths = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
      __lib.path = `${__lib.paths.find(path => fs.existsSync(`${path}/${__lib.name}`))}/${__lib.name}`;
      load(__lib.path);
   }

   // command names: memberHello (default), whatsmyuri, autoCompact, compact,
   // dbList, appendOplogNote, shardingState, memberCmd, mongosCmd, shardCmd,
   // csrsCmd, csrsHostCmd. autoCompact and compact are the in-file stubs.

   function parseReplSetHosts(hostString) {
      const { setName = null, seedList = null } = /^(?<setName>[^/]+)\/(?<seedList>.+)$/.exec(hostString)?.groups || {};
      if (!setName || !seedList) throw new Error(`Invalid replSet connection string: ${hostString}`);

      return { setName, seedList };
   }

   function discoverRSMembers(errors = []) {
      /*
       *  returns an array of healthy, non-hidden data bearing replica set members
       */
      try { // attempt to grab the replSet status to discover hidden nodes
         return rs.status().members.filter(
            ({ health, 'stateStr': role }) => health === 1 && role !== 'ARBITER'
         ).map(
            ({ name, 'stateStr': role }) => ({ "name": "mongod", "host": name, "role": role })
         );
      } catch(e1) {
         try {
            const { hosts = [], passives = [] } = db.hello();
            return [...hosts, ...passives].map(
               name => ({ "name": "mongod", "host": name })
            );
         } catch(e2) {
            errors.push({
               "step": "discoverRSMembers",
               "message": e2.errmsg ?? e2.message ?? String(e2)
            });
            return [];
         }
      }
   }

   function discoverRSName(errors = []) {
      /*
       *  returns the replica set name
       */
      try { // attempt to grab the replSet config to discover the set name
         return rs.config()._id;
      } catch(e1) {
         try {
            return db.hello().setName ?? '';
         } catch(e2) {
            errors.push({
               "step": "discoverRSName",
               "message": e2.errmsg ?? e2.message ?? String(e2)
            });
            return '';
         }
      }
   }

   function discoverMongos(errors = []) {
      /*
       *  returns an array of available mongos instances attached to the sharded cluster
       */
      const namespace = db.getSiblingDB('config').getCollection('mongos');
      const options = {
         "allowDiskUse": true,
         "readConcern": { "level": "local" },
         "comment": "Discovering living mongos processes"
      };
      const offsetMS = 60000; // 1min defined here because the constant is specific to this function
      const pipeline = [
         { "$match": {
            "$expr": {
               "$gte": ["$ping", { "$subtract": ["$$NOW", offsetMS] }]
         } } },
         { "$project": {
            "_id": 0,
            "name": "mongos",
            "host": {
               "$cond": [
                  { "$eq": [
                     { "$ifNull": [{ "$first": "$advisoryHostFQDNs" }, null] },
                     null
                  ] },
                  "$_id",
                  { "$concat": [
                     // Port is the last colon field: host:27017 and [ipv6]:port.
                     { "$first": "$advisoryHostFQDNs" },
                     ":",
                     { "$last": { "$split": ["$_id", ":"] } }
                  ] }
               ]
            }
         } }
      ];
      try {
         return namespace.aggregate(pipeline, options).toArray();
      } catch(e) {
         errors.push({
            "step": "discoverMongos",
            "message": e.errmsg ?? e.message ?? String(e)
         });
         return [];
      }
   }

   function discoverShards(errors = []) {
      /*
       *  returns an array of available shards
       */
      let shards = [];
      try {
         shards = db.adminCommand({ "listShards": 1 }).shards ?? [];
      } catch(e) {
         errors.push({
            "step": "discoverShards",
            "message": e.errmsg ?? e.message ?? String(e)
         });
         return [];
      }

      return shards.filter(({ state } = {}) =>
            state === 1
         ).map(({ _id, host } = {}) => (
            { "name": _id, "host": host }
         ));
   }

   function discoverCSRSshard(errors = []) {
      /*
       *  returns an array with the CSRS 'config' shard
       */
      let csrs = [];
      try {
         csrs = db.getSiblingDB('admin').getCollection('system.version').find(
            { "_id": "shardIdentity" }
         ).toArray();
      } catch(e) {
         errors.push({
            "step": "discoverCSRSshard",
            "message": e.errmsg ?? e.message ?? String(e)
         });
         return [];
      }

      return csrs.map(({ shardName, configsvrConnectionString } = {}) => (
         { "name": shardName, "host": configsvrConnectionString }
      ));
   }

   function discoverShardedHosts(shards = [], errors = []) {
      /*
       *  returns an array of hosts across all available shards
       */
      if (!Array.isArray(shards)) return [];

      return shards.flatMap(({ name, host } = {}) => {
         try {
            const { setName, seedList } = parseReplSetHosts(host);
            return seedList.split(',').map(seed => ({ 'name': setName, 'host': seed }));
         } catch(e) {
            errors.push({
               "step": "discoverShardedHosts",
               "name": name,
               "host": host,
               "message": e.errmsg ?? e.message ?? String(e)
            });
            return [];
         }
      });
   }

   const hostNameFromHostPort = value => {
      const s = (value == null) ? '' : String(value);
      if (!s) return '';
      if (s.charAt(0) === '[') {
         const end = s.indexOf(']');
         return (end > 1) ? s.substring(1, end) : s;
      }
      const first = s.indexOf(':');
      const last = s.lastIndexOf(':');
      if (first === -1) return s;
      if (first !== last) return s;
      return (/^\d+$/).test(s.substring(last + 1)) ? s.substring(0, last) : s;
   };

   async function me(node) {
      /*
       *  node's self-identity: hostInfo hostname, else serverStatus().host, else hello().me
       */
      try {
         const hostname = (await node.hostInfo())?.system?.hostname;
         if (hostname) return hostname;
      } catch(_) { /* unauthorized / Atlas */ }
      try {
         const name = hostNameFromHostPort((await node.serverStatus())?.host);
         if (name) return name;
      } catch(_) { /* fall through */ }
      try {
         const name = hostNameFromHostPort((await node.hello())?.me);
         if (name) return name;
      } catch(_) { /* fall through */ }
      return 'unknown';
   }

   async function connectAndExec({ name, host } = {}, cmdFn = async() => {}, { targetType = null, readPreference = 'nearest' } = {}) {
      /*
       *  connect to the target and execute a command
       *  setting read preferences to a specific target doesn't necessarily align with cmdFn read preferences
       *  therefore the operator will need to exercise discretion for the appropriate read preferences per command
       */

      // Document shape
      // {
      //    "success": <bool>, // execution status
      //    "target": <string>, // what actually got targetted
      //    "process": <string>, // what we tried to target
      //    "name": <string>, // name of the target
      //    "host": <string>, // host of the target
      //    "cmdOpts": <object>, // command options
      //    "results": <array|object> | <null>, // command results or null
      //    "error": <string> | <null> // reported errors or null
      // }

      try {
         const node = connect(buildConnectionURI({ host, targetType }));
         return {
            "success": true,
            "target": await me(node),
            "process": targetType,
            "name": name,
            "host": host,
            "cmdOpts": { "readPreference": readPreference },
            "results": await cmdFn(node, { "readPreference": readPreference }),
            "error": null
         };
      } catch(e) {
         return {
            "success": false,
            "target": host ?? name ?? 'unknown',
            "process": targetType,
            "name": name,
            "host": host,
            "cmdOpts": { "readPreference": readPreference },
            "results": null,
            "error": e.errmsg ?? e.message ?? String(e)
         };
      }
   }

   async function execAll(targets = [], cmdFn = async() => {}, options = {}) {
      /*
       *  execute a command on all targets
       *  async exec wrapper to parallelise tasks
       */
      const settled = await Promise.allSettled(
         targets.map(target => connectAndExec(target, cmdFn, options))
      );
      // filter out rejected promises so we don't stop processing
      return settled.map(({ status, value, reason }) => {
         return status === 'fulfilled'
            ? value
            : { // return rejected promises so we log the errors
               "success": false,
               "target": null,
               "process": options.targetType,
               "name": null,
               "host": null,
               "cmdOpts": { "readPreference": options.readPreference },
               "results": null,
               "error": String(reason)
            };
      });
   }

   function isSharded() {
      /*
       *  is mongos process
       */
      return db.hello().msg === 'isdbgrid';
   }

   function isLoadBalanced() {
      /*
       *  is load balanced topology (Flex cluster?)
       */
      console.log('[TODO] isLoadBalanced() method is not implemented yet');

      return false;
   }

   function isStandalone() {
      /*
       *  is standalone topology
       */
      console.log('[TODO] isStandalone() method is not implemented yet');

      return false;
   }

   function decomposeParentUri(rawUri = db.getMongo().getURI()) {
      /*
       *  Parent session URI → parts for rebuilding legacy mongodb:// child URIs.
       *  Public Mongo.getURI(); mongosh _uri is private and can lag.
       *  WHATWG URL rejects comma-separated hosts: parse userinfo and query
       *  via the first host. Child hosts come from topology discovery.
       *  Do not log the URI.
       */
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
      } catch(e) {
         throw new Error(`decomposeParentUri: cannot parse parent URI (${e.message})`);
      }

      const searchParams = new URLSearchParams(url.searchParams);
      // SRV options must not ride onto non-SRV / multi-host / direct child URIs
      searchParams.delete('srvMaxHosts');
      searchParams.delete('srvServiceName');
      searchParams.delete('srvQueryTimeoutMS');

      return {
         "isSrv": isSrv,
         "parentHost": url.hostname || '',
         "username": url.username || '',
         "password": url.password || '',
         "pathname": url.pathname && url.pathname.length ? url.pathname : '/',
         "searchParams": searchParams
      };
   }

   function formatLegacyMongoUri({ username = '', password = '', hosts, pathname = '/', searchParams } = {}) {
      /*
       *  Always emit mongodb:// (never mongodb+srv). Re-encode userinfo:
       *  URL() may return decoded or already-percent-encoded username/password.
       */
      if (!hosts) {
         throw new Error('formatLegacyMongoUri: hosts required');
      }

      const encodePart = (value) => {
         let decoded = String(value);
         try { decoded = decodeURIComponent(decoded); } catch(_) { /* keep raw */ }
         return encodeURIComponent(decoded);
      };
      let auth = '';
      if (username) {
         auth = encodePart(username);
         if (password !== '' && password != null) {
            auth += `:${encodePart(password)}`;
         }
         auth += '@';
      }
      const path = pathname || '/';
      const q = searchParams && searchParams.toString ? searchParams.toString() : '';
      return `mongodb://${auth}${hosts}${path}${q ? `?${q}` : ''}`;
   }

   function buildConnectionURI({ host, targetType } = {}) {
      /*
       *  returns MongoClient() URI to construct new targetted connections
       *  by design, the discovery scope is limited to the current 'db' context
       *  parent mongodb+srv is decomposed; children are always legacy mongodb://
       */
      const parent = decomposeParentUri();
      const params = new URLSearchParams(parent.searchParams);

      // optimise params for direct / targeted connections
      params.delete('tags');
      params.delete('readPreferenceTags');
      params.delete('maxStalenessSeconds');
      params.delete('minPoolSize');
      params.delete('maxPoolSize');
      // srvMaxHosts / srvServiceName / srvQueryTimeoutMS already stripped in decomposeParentUri

      // mongodb+srv implies TLS by default; mongodb:// does not — apply if unset
      if (parent.isSrv && !params.has('tls') && !params.has('ssl')) {
         params.set('tls', 'true');
      }

      const mode = ['shard', 'csrs', 'replSet'].includes(targetType) ? 'replSet' : 'direct';
      let hosts = '';

      switch (mode) {
         case 'direct': {
            hosts = host;
            params.delete('replicaSet');
            params.set('readPreference', 'nearest');
            params.set('directConnection', 'true');
            break;
         }
         case 'replSet': {
            const { setName, seedList } = parseReplSetHosts(host);
            hosts = seedList;
            params.set('readPreference', 'primaryPreferred');
            params.set('directConnection', 'false');
            params.set('replicaSet', setName);
            break;
         }
         // case 'loadBalanced':
         //    ...
         //    break;
         // default:
         //    throw new Error(`Unsupported target type: ${targetType}`);
      }

      params.sort();
      return formatLegacyMongoUri({
         "username": parent.username,
         "password": parent.password,
         "hosts": hosts,
         "pathname": parent.pathname,
         "searchParams": params
      });
   }

   function discoverTopology() {
      /*
       *  discover topology type
       */
      const sharded = isSharded();
      const topology = {
         "type": sharded ? 'sharded' : 'replSet',
         "mongos": [],
         "csrs": [],
         "shards": [],
         "replSetName": '',
         "csrsHosts": [],
         "members": [],
         "errors": []
      };
      if (sharded) {
         topology.mongos = discoverMongos(topology.errors);
         topology.csrs = discoverCSRSshard(topology.errors);
         topology.shards = discoverShards(topology.errors);
         topology.csrsHosts = discoverShardedHosts(topology.csrs, topology.errors);
         topology.members = discoverShardedHosts(topology.shards, topology.errors);
      } else {
         topology.replSetName = discoverRSName(topology.errors);
         topology.members = discoverRSMembers(topology.errors);
      }

      return topology;
   }

   async function mongosCmd(client, options) {
      // return 'I am a mongos found on ' + await me(client);
      return await whatsmyuri(client, options);
   }

   async function shardCmd(client, options) {
      return 'I am a shard primary found at ' + await me(client);
   }

   async function csrsCmd(client, options) {
      return 'I am the CSRS primary found at ' + await me(client);
   }

   async function csrsHostCmd(client, options) {
      // https://www.mongodb.com/docs/manual/reference/supported-shard-direct-commands/
      return 'I am a CSRS member host found at ' + await me(client);
   }

   async function memberCmd(client, options) {
      // https://www.mongodb.com/docs/manual/reference/supported-shard-direct-commands/
      return await whatsmyuri(client, options);
      // return await autoCompact(client, options);
      // return await compact(client, options);
   }

   // async function memberCmd(client) {
   //    return 'I am a member host found at ' + await me(client);
   // }

   // async function hostCmd(client, options) {
   //    return await autoCompact(client, options);
   // }

   async function autoCompact(db, options) {
      return db.getSiblingDB('admin').runCommand({
         "autoCompact": true,
         "freeSpaceTargetMB": 1,
         "runOnce": true
      }, options);
   }

   async function compact(db, options) {
      return db.getSiblingDB('database').runCommand({
         "compact": 'collection',
         "force": true
      }, options);
   }

   function errorText(e) {
      if (e == null) return 'unknown error';
      return e.errmsg ?? e.message ?? String(e);
   }

   function dirOf(file) {
      const s = String(file || '');
      const slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
      if (slash < 0) return '.';
      if (slash === 0) return '/';
      return s.slice(0, slash);
   }

   function cliScriptDirs() {
      /*
       *  Directory of the CLI -f/--file (or positional *.js), plus this
       *  file's directory while load() or --file is evaluating it.
       */
      const dirs = [];
      const add = (dir) => {
         if (typeof dir === 'string' && dir.length > 0 && !dirs.includes(dir)) dirs.push(dir);
      };
      const argv = (typeof process !== 'undefined' && Array.isArray(process.argv)) ? process.argv : [];
      for (let i = 2; i < argv.length; i++) {
         const a = String(argv[i]);
         let file = '';
         if (a === '-f' || a === '--file') {
            if (i + 1 < argv.length) file = String(argv[++i]);
         } else if (a.startsWith('--file=')) {
            file = a.slice(7);
         } else if (a === '--eval') {
            i++;
         } else if (a.startsWith('--eval=') || a.startsWith('-')) {
            continue;
         } else if (/\.(js|mongodb)$/i.test(a)) {
            file = a;
         }
         if (file) add(dirOf(file));
      }
      if (typeof __dirname === 'string') add(__dirname);
      return dirs;
   }

   function findScript(name) {
      /*
       *  Same search as dbstats uses for mdblib, plus the CLI script directory
       *  so `mongosh -f src/discovery.js` finds a sibling script.
       */
      const dirs = [];
      const add = (dir) => {
         if (typeof dir === 'string' && dir.length > 0 && !dirs.includes(dir)) dirs.push(dir);
      };
      if (typeof process !== 'undefined' && process.env) {
         add(process.env.MDBLIB);
         if (process.env.HOME) add(`${process.env.HOME}/.mongodb`);
      }
      add('.');
      cliScriptDirs().forEach(add);
      const fsys = (typeof fs !== 'undefined') ? fs : null;
      if (!fsys || typeof fsys.existsSync !== 'function') {
         throw new Error(`discovery.js: fs.existsSync is required to find ${name}`);
      }
      for (let i = 0; i < dirs.length; i++) {
         const full = `${String(dirs[i]).replace(/[\\/]$/, '')}/${name}`;
         if (fsys.existsSync(full)) return full;
      }
      throw new Error(`discovery.js: ${name} not found in MDBLIB, ~/.mongodb, the working directory, or the discovery.js directory`);
   }

   async function settle(value) {
      if (value && typeof value.then === 'function') return await value;
      return value;
   }

   function memberSession() {
      /*
       *  Facade for the pinned db. hello, name, and snapshot use that
       *  Database. Null when this shell has no mdblib.for.
       */
      if (typeof mdblib !== 'undefined' && mdblib && typeof mdblib.for === 'function') {
         return mdblib.for(db);
      }
      return null;
   }

   function clearSessionSnapshot() {
      /*
       *  Drop the snapshot for the current db's Mongo client.
       *  mdblib 2.0 exposes clearSessionFor. The property assignments are
       *  the one-slot library (tag mdblib-1.6.0).
       */
      if (typeof clearSessionFor === 'function') {
         clearSessionFor((typeof db !== 'undefined') ? db : null);
         return;
      }
      if (typeof sessionSnapshot !== 'function') return;
      sessionSnapshot.cached = null;
      sessionSnapshot.helloDoc = null;
      sessionSnapshot.serverVerParsed = null;
      sessionSnapshot.serverVerString = null;
   }

   async function closeOpened(mongo) {
      if (!mongo || typeof mongo.close !== 'function') return;
      try {
         await settle(mongo.close());
      } catch (_) { /* already closed */ }
   }

   async function withDirectMember(host, fn) {
      /*
       *  Pin one mongod. connect() returns a new Database.
       *  Save the shell db first. withChildSession swaps db, starts that
       *  client's snapshot cold, and restores db. The shell slot stays.
       *  withChildSession exists only after mdblib loads.
       *  memberHello.js does not load it.
       */
      const parentDb = (typeof db !== 'undefined') ? db : null;
      const uri = buildConnectionURI({ "host": host, "targetType": "mongod" });
      let opened = null;
      let mongo = null;
      try {
         opened = await settle(connect(uri));
         if (parentDb) db = parentDb;
         mongo = (opened && typeof opened.getMongo === 'function') ? opened.getMongo() : null;
         mongo = await settle(mongo);
         if (typeof withChildSession === 'function' && mongo && typeof mongo.getDB === 'function') {
            return await withChildSession(mongo, fn);
         }
         const childDb = (mongo && parentDb && typeof mongo.getDB === 'function')
            ? mongo.getDB(parentDb.getName())
            : opened;
         db = childDb;
         clearSessionSnapshot();
         try {
            return await fn();
         } finally {
            if (parentDb) db = parentDb;
            if (typeof __collStatsOnMongos !== 'undefined') __collStatsOnMongos = undefined;
         }
      } finally {
         if (parentDb) db = parentDb;
         await closeOpened(mongo);
      }
   }

   async function readHello() {
      let doc;
      if (typeof db.hello === 'function') doc = db.hello();
      else doc = db.adminCommand({ "hello": 1 });
      doc = await settle(doc);
      return (doc && typeof doc === 'object') ? doc : {};
   }

   function roleFromHello(doc) {
      if (!doc || typeof doc !== 'object') return { "role": '', "arbiter": false };
      if (doc.arbiterOnly === true) return { "role": 'ARBITER', "arbiter": true };
      if (doc.hidden === true) return { "role": 'HIDDEN', "arbiter": false };
      if (doc.secondary === true) return { "role": 'SECONDARY', "arbiter": false };
      if (doc.isWritablePrimary === true || doc.ismaster === true) return { "role": 'PRIMARY', "arbiter": false };
      return { "role": '', "arbiter": false };
   }

   function memberSortRank(role) {
      const r = String(role || '').toUpperCase();
      if (r === 'SECONDARY' || r === 'HIDDEN') return 0;
      if (r === 'PRIMARY') return 2;
      return 1;
   }

   function noteHello(member, doc, warnings) {
      const me = (doc && doc.me != null) ? String(doc.me).trim() : '';
      const host = member && member.host ? String(member.host).trim() : '';
      if (me && host && me !== host) {
         warnings.push({
            "code": 'helloMe',
            "message": `hello().me is ${me} for ${host}`
         });
      }
      const writable = !!(doc && (doc.isWritablePrimary === true || doc.ismaster === true));
      const role = String((member && member.role) || '').toUpperCase();
      if (writable && (role === 'SECONDARY' || role === 'HIDDEN')) {
         warnings.push({
            "code": 'writablePrimary',
            "message": `pinned ${role} ${host} is the writable primary`
         });
      }
   }

   async function orderDataMembers(members) {
      /*
       *  Secondaries and hidden members, then other roles, then the primary.
       *  Seed lists have no role: a direct hello sets it and skips arbiters.
       *  A failed probe keeps the member so the profile records the error.
       */
      const list = Array.isArray(members) ? members : [];
      const rows = [];
      for (let i = 0; i < list.length; i++) {
         const member = list[i] || {};
         const host = member.host ? String(member.host).trim() : '';
         if (!host) continue;
         let role = member.role ? String(member.role) : '';
         if (role.toUpperCase() === 'ARBITER') continue;
         if (!role) {
            try {
               const doc = await withDirectMember(host, readHello);
               const probed = roleFromHello(doc);
               if (probed.arbiter) continue;
               role = probed.role;
            } catch (_) {
               role = '';
            }
         }
         rows.push({
            "member": { "name": member.name || '', "host": host, "role": role },
            "index": i
         });
      }
      rows.sort((a, b) => {
         const d = memberSortRank(a.member.role) - memberSortRank(b.member.role);
         return d !== 0 ? d : a.index - b.index;
      });
      return rows.map(row => row.member);
   }

   function readMemberHello(loaded) {
      /*
       *  mongosh load() returns true. memberHello.js publishes the identity
       *  on globalThis because an async IIFE is strict.
       */
      if (loaded && typeof loaded === 'object') return loaded;
      const published = (typeof globalThis !== 'undefined') ? globalThis.__memberHelloLast : undefined;
      if (published && typeof published === 'object') return published;
      return null;
   }

   function clearMemberHello() {
      if (typeof globalThis !== 'undefined') globalThis.__memberHelloLast = undefined;
   }

   function memberResult(member, ok, payload, warnings, error) {
      return {
         "ok": ok === true,
         "host": member.host,
         "role": member.role || '',
         "name": member.name || '',
         "payload": payload,
         "warnings": Array.isArray(warnings) ? warnings : [],
         "error": error
      };
   }

   function readCommand() {
      /*
       *  --eval 'var command = ...' is a global. This IIFE is strict, so
       *  the value is only read.
       */
      if (typeof command !== 'undefined') return command;
      if (typeof globalThis !== 'undefined' && typeof globalThis.command !== 'undefined') return globalThis.command;
      return undefined;
   }

   function commandSpec() {
      /*
       *  A string selects a stub. A function is the command. The default
       *  string is memberHello. A function is called as fn(db, session).
       *  A named stub is called as fn(db). Its second parameter stays
       *  command options, which this walk does not pass.
       */
      const value = readCommand();
      if (typeof value === 'function') {
         const label = typeof value.name === 'string' ? value.name.trim() : '';
         return { "kind": 'user', "name": label || 'function', "fn": value };
      }
      if (value != null && typeof value !== 'string') {
         throw new Error('discovery.js: command must be a name or a function');
      }
      const name = (typeof value === 'string' && value.trim()) ? value.trim() : 'memberHello';
      const resolved = resolveCommand(name);
      return {
         "kind": resolved.name === 'memberHello' ? 'script' : 'fn',
         "name": resolved.name,
         "fn": resolved.fn
      };
   }

   function commandTable() {
      return {
         "memberHello": null,
         "whatsmyuri": whatsmyuri,
         "autoCompact": autoCompact,
         "compact": compact,
         "dbList": dbList,
         "appendOplogNote": appendOplogNote,
         "shardingState": shardingState,
         "memberCmd": memberCmd,
         "mongosCmd": mongosCmd,
         "shardCmd": shardCmd,
         "csrsCmd": csrsCmd,
         "csrsHostCmd": csrsHostCmd
      };
   }

   function resolveCommand(name) {
      const table = commandTable();
      if (!Object.prototype.hasOwnProperty.call(table, name)) {
         const names = Object.keys(table).join(', ');
         throw new Error(`discovery.js: unknown command ${name}. Commands: ${names}`);
      }
      return { "name": name, "fn": table[name] };
   }

   function commandRejected(payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
      return payload.ok === 0 || payload.ok === false;
   }

   async function profileMember(member, spec, scriptPath) {
      const warnings = [];
      try {
         const payload = await withDirectMember(member.host, async () => {
            const session = memberSession();
            try {
               const helloDoc = session ? await settle(session.hello(true)) : await readHello();
               noteHello(member, helloDoc, warnings);
            } catch (e) {
               warnings.push({ "code": 'hello', "message": errorText(e) });
            }
            if (spec.kind === 'script') {
               clearMemberHello();
               const loaded = await load(scriptPath);
               const identity = readMemberHello(loaded);
               clearMemberHello();
               return identity;
            }
            if (spec.kind === 'user') return await spec.fn(db, session);
            return await spec.fn(db);
         });
         if (spec.kind === 'script') {
            if (!payload || typeof payload !== 'object') {
               return memberResult(member, false, null, warnings, 'memberHello.js returned no result');
            }
            const contractWarnings = Array.isArray(payload.warnings) ? payload.warnings : [];
            return memberResult(member, true, payload, warnings.concat(contractWarnings), null);
         }
         if (payload == null) {
            return memberResult(member, false, null, warnings, `${spec.name} returned no result`);
         }
         if (commandRejected(payload)) {
            const message = payload.errmsg || payload.message || `${spec.name} returned ok: 0`;
            return memberResult(member, false, payload, warnings, String(message));
         }
         return memberResult(member, true, payload, warnings, null);
      } catch (e) {
         return memberResult(member, false, null, warnings, errorText(e));
      }
   }

   async function dbList(client, options) {
      return client.getSiblingDB('admin').runCommand({ "listDatabases": 1, "nameOnly": false }, options).databases;
   }

   async function appendOplogNote(client, options) {
      return await client.adminCommand({
         "appendOplogNote": 1,
         "data": {
            "msg": "Advance the change stream highwatermark token timestamp"
         }
      }, options);
   }

   async function shardingState(client, options) {
      return await client.adminCommand({
         "shardingState": 1
      }, options);
   }

   async function whatsmyuri(db, options) {
      return await db.adminCommand({ "whatsmyuri": 1 }, options);
   }

   async function main() {
      /*
       *  Discover the topology, then run the named command on each data
       *  member. Serial, direct, secondaries first. mongos and CSRS are
       *  not targets. Standalone and load-balanced types stay TBA.
       *  An unknown command throws before any connection.
       */
      const spec = commandSpec();
      const scriptPath = spec.kind === 'script' ? findScript('memberHello.js') : '';
      const topology = discoverTopology();
      const members = await orderDataMembers(topology.members);
      const results = { "members": [] };
      for (let i = 0; i < members.length; i++) {
         results.members.push(await profileMember(members[i], spec, scriptPath));
      }
      return { "command": spec.name, topology, results };
   }

   console.log(await main());
})();

// EOF
