// SPDX-License-Identifier: MIT
(async() => {
   /*
    *  Name: "ctxDemo.js"
    *  Version: "0.2.14"
    *  Description: "demonstrates db injection after load() — lexical scope vs mdblib.for(db)"
    *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
    *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
    *  Roadmap: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/ROADMAP.md" (required context)
    *
    *  Legacy archive line: v0.1.0 in legacy/mongo-shell is the frozen sketch
    *  (it still falls back to isMaster). This live file is v0.2.14 on the
    *  mongosh line. See ROADMAP.md → ctxDemo.js.
    *
    *  Notes:
    *  - mongosh only
    *  - sections 0–7 use a stand-in library defined in this file.
    *    The driver client is driverMongoClient from mdblib.js when that
    *    file is on $MDBLIB, ~/.mongodb, or the working directory
    *  - section 8 loads mdblib.js when for() is not already loaded, from
    *    $MDBLIB, ~/.mongodb, or the working directory. It prints pass or fail
    *    for name, identity, the lexical trap, a shared snapshot, scope,
    *    serverVer, fCV, host, hostInfo, serverCmdLineOpts, serverStatus,
    *    isAtlasPlatform, pid, nonce, bsonMax, maxMessageSizeBytes,
    *    maxWriteBatchSize, isSharded, stats, collStats, databases,
    *    collections, and catalog on the shell client. On a shared tier a
    *    hidden admin or system.version passes when the siblings agree.
    *    It does not throw. A missing file skips it. An already loaded
    *    library is left in place
    *  - hello() only. No isMaster fallback (SERVER-49989; replies differ)
    *  - sibling getSiblingDB() handles share one Mongo client
    *  - a targeted context is a directConnection client to one hello.hosts
    *    member (primary and the other members). connect(parent URI) is not
    *    that: server selection can land on the same member again
    *  - in sections 0–7, identity(), hello(), snapshot(), and scope() await
    *    the driver client's command(). Shell hello(), runCommand(), and
    *    stats() return on the current turn, so Promise.all of those does
    *    not overlap. snapshot() stores the in-flight hello promise on the
    *    Mongo client. Section 6 still awaits, but it stores the resolved
    *    hello in one let. Section 8 calls the real shell helpers
    *  - never prints a URI
    *  - sections 0–7 are the walkthrough. Each prints the use case, the
    *    restriction, and the values to read. Section 8 is the pass/fail
    *    check of the loaded library
    *
    *  Usage:
    *    mongosh [connection options] [--quiet] [-f|--file] </path/to/>ctxDemo.js
    */

   /*
    *  Stand-in for mdblib.js
    *
    *  load() would evaluate this in the shell global. Function bodies that
    *  mention `db` as a free identifier therefore always resolve to
    *  globalThis.db — the session's *current* database — not a local
    *  `const db` at the call site.
    *
    *  for(db) closes over the Database (name, stats). A hello snapshot is
    *  keyed by getMongo(). Sibling databases share that snapshot. Two
    *  members do not.
    */

   async function identityFromGlobalDb() {
      /*
       *  How mdblib helpers look today: free `db`, no parameter.
       *  The read is awaited. The handle is still the shell's current db.
       */
      return describe('globalThis.db', db);
   }

   async function identityFrom(db) {
      /*
       *  Internal helper: Database is always an argument.
       */
      return describe('injected', db);
   }

   const snapshotByMongo = new WeakMap();
   const flight = { "started": 0, "returned": 0, "maxInFlight": 0 };
   const clockOrigin = process.hrtime.bigint();

   function elapsedMs() {
      return Math.round(Number(process.hrtime.bigint() - clockOrigin) / 1e4) / 100;
   }

   function isThenable(value) {
      return !!(value && typeof value.then === 'function' && typeof value.close !== 'function');
   }

   async function awaitPlain(value) {
      if (isThenable(value)) return await value;
      return value;
   }

   /*
    *  Shell Database.runCommand() / hello() return the document on this turn.
    *  The driver MongoClient.command() returns a Promise, which is what lets
    *  Promise.all keep one hello in flight per member.
    */
   function commandAsync(handle, command) {
      /*
       *  driverMongoClient is the mdblib lookup. This stand-in does not
       *  add a primary read preference: a direct member keeps the client's
       *  preference. A miss uses shell runCommand, which does not overlap.
       */
      const client = typeof driverMongoClient === 'function' ? driverMongoClient(handle) : null;
      if (client && typeof client.db === 'function') {
         return client.db(handle.getName()).command(command);
      }
      return handle.runCommand(command);
   }

   async function readHelloAsync(handle) {
      /*
       *  One-shot hello. No topologyVersion and no maxAwaitTimeMS.
       */
      const startedMs = elapsedMs();
      const pending = commandAsync(handle, { "hello": 1 });
      const asyncCommand = isThenable(pending);
      if (asyncCommand) {
         flight.started++;
         const inFlight = flight.started - flight.returned;
         if (inFlight > flight.maxInFlight) flight.maxInFlight = inFlight;
      }
      let doc;
      try {
         doc = await awaitPlain(pending) || {};
      } finally {
         if (asyncCommand) flight.returned++;
      }
      return {
         "me": doc.me ?? null,
         "msg": doc.msg ?? null,
         "setName": doc.setName ?? null,
         "writable": doc.isWritablePrimary === true,
         "secondary": doc.secondary === true,
         "hosts": Array.isArray(doc.hosts) ? doc.hosts.filter(Boolean) : [],
         "primary": doc.primary || doc.me || null,
         "startedMs": startedMs,
         "returnedMs": elapsedMs(),
         "asyncCommand": asyncCommand
      };
   }

   async function snapshotOf(handle) {
      /*
       *  Per Mongo client. Store the promise before awaiting so a second
       *  caller on this client shares the command already in flight.
       *  A sibling database hits. A direct client to another member misses.
       */
      const mongo = handle.getMongo();
      let pending = snapshotByMongo.get(mongo);
      const hit = !!pending;
      if (!pending) {
         pending = readHelloAsync(handle);
         snapshotByMongo.set(mongo, pending);
      }
      const hello = await pending;
      return {
         "cache": "weakmap",
         "hit": hit,
         "dbName": handle.getName(),
         "me": hello.me,
         "setName": hello.setName,
         "writable": hello.writable,
         "secondary": hello.secondary,
         "cachedMongoIsHandle": true,
         "startedMs": hello.startedMs,
         "returnedMs": hello.returnedMs,
         "asyncCommand": hello.asyncCommand === true
      };
   }

   async function dbScope(handle) {
      /*
       *  Database-scoped. Not stored on the Mongo snapshot.
       *  Same async command path as fetchDbStats. scale 1 keeps the reply small.
       */
      try {
         const stats = await awaitPlain(commandAsync(handle, { "dbStats": 1, "scale": 1 })) || {};
         return {
            "dbName": handle.getName(),
            "collections": stats.collections,
            "objects": stats.objects
         };
      } catch(e) {
         return { "dbName": handle.getName(), "error": scrub(e.errmsg ?? e.message ?? e) };
      }
   }

   function createLib(db) {
      /*
       *  Bound facade. Nested calls close over THIS db, not the shell current db.
       *  name() is local. The commands return promises.
       */
      return {
         db,
         identity: () => identityFrom(db),
         hello: () => readHelloAsync(db),
         name: () => db.getName(),
         snapshot: () => snapshotOf(db),
         scope: () => dbScope(db)
      };
   }

   const mdblib = {
      for: createLib,
      identity: identityFrom
   };

   async function describe(label, handle) {
      let hello = {};
      try {
         hello = await readHelloAsync(handle);
      } catch(e) {
         hello = { "ok": 0, "error": scrub(e.errmsg ?? e.message ?? e) };
      }
      const parentMongo = globalThis.db.getMongo();
      return {
         "label": label,
         "dbName": handle.getName(),
         "me": hello.me ?? null,
         "msg": hello.msg ?? null,
         "writable": hello.writable === true,
         "secondary": hello.secondary === true,
         "sameMongoAsParent": handle.getMongo() === parentMongo
      };
   }

   function banner(title) {
      console.log(`\n==== ${title} ====`);
   }

   function explain(text) {
      /*
       *  Printed use-case note. Kept next to the banner so a run documents
       *  itself without a second file.
       */
      const body = String(text).replace(/^[ \t]+/gm, '').trim();
      console.log(`\n${body}`);
   }

   function show(step, value) {
      console.log(`\n${step}`);
      console.log(value);
   }

   function scrub(value) {
      return String(value).replace(/mongodb(\+srv)?:\/\/\S+/gi, 'mongodb://…');
   }

   /*
    *  One hello.hosts entry, pinned. Copies parent userinfo. Does not log the URI.
    *  Drops replicaSet so the driver cannot select a different member.
    */
   function directMemberUri(host) {
      const raw = parent.getMongo().getURI();
      if (!raw || typeof raw !== 'string') throw new Error('missing parent URI');
      const isSrv = /^mongodb\+srv:/i.test(raw);
      const withoutScheme = raw.replace(/^mongodb(\+srv)?:\/\//i, '');
      const authEnd = withoutScheme.search(/[/?]/);
      const authority = authEnd >= 0 ? withoutScheme.slice(0, authEnd) : withoutScheme;
      const at = authority.lastIndexOf('@');
      const userinfo = at >= 0 ? authority.slice(0, at) : '';
      const listed = at >= 0 ? authority.slice(at + 1) : authority;
      const rest = authEnd >= 0 ? withoutScheme.slice(authEnd) : '/';
      const firstHost = (listed.split(',')[0] || 'localhost').trim() || 'localhost';
      let url;
      try {
         url = new URL(`mongodb://${userinfo ? `${userinfo}@` : ''}${firstHost}${rest || '/'}`);
      } catch(e) {
         throw new Error(`directMemberUri: cannot parse parent URI (${scrub(e.message)})`);
      }
      const params = new URLSearchParams(url.searchParams);
      params.delete('replicaSet');
      params.delete('loadBalanced');
      params.delete('readPreference');
      params.delete('readPreferenceTags');
      params.delete('tags');
      params.set('directConnection', 'true');
      params.set('readPreference', 'primaryPreferred');
      params.set('serverSelectionTimeoutMS', '5000');
      params.set('connectTimeoutMS', '5000');
      if (isSrv && !params.has('tls') && !params.has('ssl')) params.set('tls', 'true');
      params.sort();
      const encodePart = (value) => {
         let decoded = String(value);
         try { decoded = decodeURIComponent(decoded); } catch(_) { /* keep raw */ }
         return encodeURIComponent(decoded);
      };
      let auth = '';
      if (url.username) {
         auth = encodePart(url.username);
         if (url.password) auth += `:${encodePart(url.password)}`;
         auth += '@';
      }
      const path = url.pathname && url.pathname.length ? url.pathname : '/';
      const q = params.toString();
      return `mongodb://${auth}${host}${path}${q ? `?${q}` : ''}`;
   }

   const children = [];

   function openDirect(host) {
      let handle;
      try {
         handle = connect(directMemberUri(host));
      } catch(e) {
         console.log(`direct connect to ${host} failed: ${scrub(e.errmsg ?? e.message ?? e)}`);
         return null;
      }
      if (handle && handle.getMongo() !== parent.getMongo()) children.push(handle);
      return handle;
   }

   function closeChildren() {
      for (const handle of children) {
         try { handle.getMongo().close(); }
         catch(e) { console.log(`close failed: ${scrub(e.errmsg ?? e.message ?? e)}`); }
      }
   }

   /*
    *  Handles under test.
    *  parent is the shell's current Database. admin and config are sibling
    *  databases on that same Mongo client. They are not targeted members.
    */
   const parent = db;
   const admin = db.getSiblingDB('admin');
   const configDb = db.getSiblingDB('config');

   if (typeof driverMongoClient !== 'function' && typeof __lib === 'undefined') {
      /*
       *  Stand-in commands use mdblib driverMongoClient. The facade in
       *  this file stays the stand-in. Section 8 still skips a second load.
       */
      try {
         const dirs = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
         const dir = dirs.find(path => path && fs.existsSync(`${path}/mdblib.js`));
         if (dir) load(`${dir}/mdblib.js`);
      } catch (e) {
         console.log(`mdblib.js did not load: ${scrub(e && (e.errmsg || e.message) || e)}`);
      }
   }

   explain(`
   Sections 0–7 walk a stand-in library. The driver client is mdblib driverMongoClient.
   Each of those sections prints the use case, the restriction, and the values to read.
   Section 8 checks that library and prints pass or fail for the shell client.
   `);

   /*
    *  Use case 0 — baseline siblings on the shell client.
    *  getSiblingDB() changes the database name only. sameMongoAsParent stays
    *  true and me stays the member the shell selected. This is the control
    *  for later sections: a name change is not a new client.
    */
   banner('0. Shell current db (baseline)');
   explain(`
   Use case: three Database handles on the shell's current Mongo client.
   Read dbName, me, and sameMongoAsParent. admin and config must change dbName
   and leave me and sameMongoAsParent put. Restriction: these handles cannot
   stand in for a direct member. Discovery's local const db is a different
   binding from this client.
   `);
   show('parent (global db)', await describe('parent', parent));
   show('admin sibling', await describe('admin sibling', admin));
   show('config sibling', await describe('config sibling', configDb));

   /*
    *  Use case 1 — lexical trap.
    *  A const db in the caller does not rebind a helper defined at load time.
    *  That is why load('mdblib.js') inside a discovery block cannot aim the
    *  library at that block's node.
    */
   banner('1. The trap: a local `const db` does not rebind loaded helpers');
   explain(`
   Use case: the caller shadows db with const db = admin, then calls a helper
   that was defined at the top of the file and reads free db.
   Read dbName. It must stay the parent, not "admin".
   Restriction: functions have to be written to take the handle. A local const
   in connectAndExec does not reach helpers that load() already defined.
   `);
   await (async function callSiteShadow() {
      const db = admin;
      void db; // deliberately unused: this is the trap
      show(
         'called with local `const db = admin` in the caller — helper still sees parent',
         await identityFromGlobalDb()
      );
   })();

   /*
    *  Use case 2 — pass the Database as an argument.
    *  identity(admin) reports admin. me stays the shell member because the
    *  argument is a sibling, not a new client. A default parameter written
    *  as db.getName() would still read the global, so the caller must pass
    *  the name from the handle.
    */
   banner('2. Explicit parameter');
   explain(`
   Use case: mdblib.identity(handle) takes the Database as an argument.
   Read dbName. parent, admin, and config must report those names. me stays
   the shell member because these are siblings, not new clients.
   Restriction: every helper in the call chain must take the handle. A default
   such as dbName = db.getName() still reads the global db.
   `);
   show('mdblib.identity(parent)', await mdblib.identity(parent));
   show('mdblib.identity(admin) — dbName is admin', await mdblib.identity(admin));
   show('mdblib.identity(configDb) — dbName is config', await mdblib.identity(configDb));

   /*
    *  Use case 3 — for(db) once per block.
    *  The facade closes over that Database. name() and identity() use it.
    *  snapshot() is keyed by getMongo(), so for(admin) hits the snapshot
    *  for(parent) just filled. for() does not open a client and does not
    *  set read preference.
    */
   banner('3. mdblib.for(db) — one facade per Database');
   explain(`
   Use case: mdblib.for(handle) binds the Database once for every method on
   the returned object. The block owns the handle. The facade does not assign
   the global db.
   Read dbName on identity(), name(), and the admin snapshot. name() must be
   "admin". The admin snapshot must be a hit and its me must match the parent,
   because both handles share getMongo().
   Restriction: for() does not open, close, or set read preference. A nested
   helper that still calls the global hello() escapes the binding.
   `);
   const mParent = mdblib.for(parent);
   const mAdmin = mdblib.for(admin);
   show('mdblib.for(parent).identity()', await mParent.identity());
   show('mdblib.for(admin).identity() — nested hello uses admin', await mAdmin.identity());
   show('mdblib.for(admin).name()', mAdmin.name());
   show('mdblib.for(parent).snapshot() — fills the shell client', await mParent.snapshot());
   show('mdblib.for(admin).snapshot() — hit, same me, dbName admin', await mAdmin.snapshot());

   const savedDb = db;
   try {
      /*
       *  Use case 4 — one direct client per advertised member.
       *  The child URI copies parent userinfo, replaces the host, sets
       *  directConnection, and drops replicaSet. pinned is hello.me === host.
       *  connect(parent URI) is not this case: server selection can land on
       *  the same member. The URI is never printed.
       */
      banner('4. Targeted member contexts (directConnection to each hello.hosts entry)');
      explain(`
      Use case: open one directConnection client per hello.hosts entry, primary
      first, then each other member. This is the discovery connect() shape.
      Read askedHost, me, pinned, writable, and secondary. pinned must be true.
      One row is the writable primary. The others are secondaries.
      sameMongoAsParent must be false: each direct client is a new Mongo object.
      Restriction: connect(parent URI) can select the same member again, so a
      matching me would not prove the clients are distinct. Fewer than two
      hello.hosts entries (mongos, standalone) skips the member walk. The
      rebuilt URI is not printed. Read preference on the pin is primaryPreferred.
      `);
      const topo = await readHelloAsync(parent);
      const hosts = topo.hosts;
      const primaryHost = topo.primary;
      show('parent topology', {
         "me": topo.me,
         "setName": topo.setName,
         "primary": primaryHost,
         "hosts": hosts,
         "writable": topo.writable,
         "secondary": topo.secondary
      });

      const members = [];
      if (!primaryHost || hosts.length < 2) {
         console.log('\nTargeted contexts need a replica set hello with a primary and another host.');
      } else {
         const ordered = [primaryHost, ...hosts.filter(host => host !== primaryHost)];
         for (const host of ordered) {
            const handle = openDirect(host);
            if (!handle) continue;
            const live = await describe(host, handle);
            members.push({
               "host": host,
               "handle": handle,
               "role": host === primaryHost ? 'primary' : 'secondary'
            });
            show(`direct ${host === primaryHost ? 'primary' : 'secondary'} ${host}`, {
               ...live,
               "askedHost": host,
               "pinned": live.me === host
            });
         }
      }

      const primaryMember = members.find(member => member.role === 'primary') || null;
      const secondaries = members.filter(member => member.role === 'secondary');

      if (!primaryMember || !secondaries.length) {
         console.log('\nCould not pin both a primary and a secondary. Later sections stay on the shell client.');
      } else {
         /*
          *  Use case 5 — one in-flight hello per member.
          *  for(member).snapshot() stores the driver command() promise on that
          *  Mongo before awaiting it. Shell hello() / runCommand() would finish
          *  the first member before the next started. withChildSession must not
          *  run inside this Promise.all: it assigns the one global db.
          */
         banner('5. Parallel facades each read their own member snapshot');
         explain(`
         Use case: Promise.all of mdblib.for(member).snapshot() across the direct
         clients. Each facade closes over its own handle.
         Read me against askedHost, writable against secondary, and startedMs
         against returnedMs. me must match askedHost. One row is writable. The
         rest are secondaries. maxInFlight must equal the member count, and the
         last start must be earlier than the first return.
         Restriction: one hello per client. Two commands on the same for() result
         stay sequential. Shell hello() and runCommand() do not overlap inside
         Promise.all. Do not call withChildSession from these tasks.
         `);
         flight.started = 0;
         flight.returned = 0;
         flight.maxInFlight = 0;
         const parallel = await Promise.all(members.map(async member => {
            const snap = await mdblib.for(member.handle).snapshot();
            return {
               "askedHost": member.host,
               "role": member.role,
               "dbName": snap.dbName,
               "me": snap.me,
               "writable": snap.writable,
               "secondary": snap.secondary,
               "hit": snap.hit,
               "asyncCommand": snap.asyncCommand,
               "startedMs": snap.startedMs,
               "returnedMs": snap.returnedMs
            };
         }));
         show('Promise.all of mdblib.for(member).snapshot()', parallel);
         const overlapped = parallel.length > 1
            && parallel.every(row => row.asyncCommand)
            && flight.maxInFlight === parallel.length;
         console.log(`\nmaxInFlight ${flight.maxInFlight} of ${parallel.length}. overlapped=${overlapped}.`);
         console.log('Expected: one row per host, me matches askedHost, one writable and the rest secondary.');

         /*
          *  Use case 6 — one session slot versus a WeakMap, then database scope.
          *  The module-level let is what sessionSnapshot is today: the first
          *  caller stamps it and every later client reuses that hello.
          *  Reads are awaited one at a time so the stamp is not itself a race.
          *  scope() is dbStats on the closed-over Database and is not cached
          *  on the Mongo client.
          */
         banner('6. One module-level snapshot vs a WeakMap, and db scope on one client');
         explain(`
         Use case: fill one let from the direct primary, then ask it for each
         secondary. A fresh WeakMap is filled from the same primary and then
         asked for those secondaries, then for admin on the primary client.
         scope() runs dbStats on the primary database and on admin.
         Read me, writable, cachedMongoIsHandle, hit, and dbName. The let must
         stay a hit, keep the primary me and writable true, and report
         cachedMongoIsHandle false for a secondary. The WeakMap must miss on
         that secondary and store that member's me. admin must hit, keep the
         primary me, and report dbName "admin". scope() dbName and collections
         must differ between the two databases.
         Restriction: these reads are one at a time so the first caller stamps
         the single let. Running the fills together would race that stamp.
         The let stores the resolved hello. It is not an in-flight promise.
         `);

         let moduleSnap = null;
         async function snapshotViaModuleLet(handle) {
            const mongo = handle.getMongo();
            const hit = moduleSnap !== null;
            const hello = await readHelloAsync(handle);
            if (!moduleSnap) {
               moduleSnap = {
                  "mongo": mongo,
                  "me": hello.me,
                  "writable": hello.writable,
                  "secondary": hello.secondary
               };
            }
            return {
               "cache": "module-let",
               "hit": hit,
               "askedHost": hello.me,
               "me": moduleSnap.me,
               "writable": moduleSnap.writable,
               "secondary": moduleSnap.secondary,
               "cachedMongoIsHandle": moduleSnap.mongo === mongo
            };
         }

         const freshByMongo = new WeakMap();
         async function snapshotViaFreshWeakMap(handle) {
            const mongo = handle.getMongo();
            let entry = freshByMongo.get(mongo);
            const hit = !!entry;
            if (!entry) {
               const hello = await readHelloAsync(handle);
               entry = {
                  "mongo": mongo,
                  "me": hello.me,
                  "writable": hello.writable,
                  "secondary": hello.secondary
               };
               freshByMongo.set(mongo, entry);
            }
            return {
               "cache": "weakmap",
               "hit": hit,
               "dbName": handle.getName(),
               "me": entry.me,
               "writable": entry.writable,
               "secondary": entry.secondary,
               "cachedMongoIsHandle": entry.mongo === mongo
            };
         }

         show('module-let filled by direct primary', await snapshotViaModuleLet(primaryMember.handle));
         show('fresh WeakMap filled by direct primary', await snapshotViaFreshWeakMap(primaryMember.handle));
         for (const member of secondaries) {
            show(
               `module-let asked for ${member.host} — hit, me stays the primary, cachedMongoIsHandle false`,
               await snapshotViaModuleLet(member.handle)
            );
            show(
               `fresh WeakMap asked for ${member.host} — miss, me is that host`,
               await snapshotViaFreshWeakMap(member.handle)
            );
         }
         const primaryAdmin = primaryMember.handle.getSiblingDB('admin');
         show(
            'fresh WeakMap asked for admin on the primary client — hit, me stays the primary, dbName is admin',
            await snapshotViaFreshWeakMap(primaryAdmin)
         );
         show('for(primary).scope()', await mdblib.for(primaryMember.handle).scope());
         show('for(primary admin).scope()  ← dbName is admin, same Mongo snapshot', await mdblib.for(primaryAdmin).scope());
         show('for(primary admin).name()', mdblib.for(primaryAdmin).name());

         /*
          *  Use case 7 — global db assignment.
          *  askedMe is read from each handle before any task assigns db, so
          *  the assignment order stays the array order (primary, then
          *  secondaries). After every assignment, each task reads the global.
          *  The last write wins for every reader. Section 5 did not, because
          *  each facade closed over its handle. finally restores the shell db.
          */
         banner('7. Assigning the global db collapses the member; for() does not');
         explain(`
         Use case: each task records its own hello.me, assigns the global db,
         waits until every assignment has happened, then reads the global.
         This is the withChildSession hazard if two member gathers overlap.
         Read askedMe and seenMe. askedMe must match askedHost. Every seenMe
         must be the last host in the list, the later assignment. Section 5
         kept a different me per row.
         Restriction: do not overlap two withChildSession calls. Record the
         handle's own me before anyone assigns the global. The shell db is
         restored after this section. The reads after the gate share the last
         client; a library gather should keep one command in flight on a client.
         `);
         for (const member of members) {
            member.askedMe = (await readHelloAsync(member.handle)).me ?? null;
         }
         let arrived = 0;
         let release;
         const bothAssigned = new Promise(resolve => { release = resolve; });
         const raced = await Promise.all(members.map(async member => {
            db = member.handle;
            arrived++;
            if (arrived === members.length) release();
            await bothAssigned;
            const seen = await identityFromGlobalDb();
            return {
               "askedHost": member.host,
               "askedMe": member.askedMe,
               "seenMe": seen.me,
               "seenDb": seen.dbName
            };
         }));
         show('both tasks read global db after every assignment', raced);
         const last = members[members.length - 1];
         console.log(`\nExpected: every seenMe is ${last.host} (the later assignment).`);
      }
   } finally {
      db = savedDb;
      closeChildren();
   }

   /*
    *  Use case 8 — the real library on the shell client.
    *  The local const mdblib above stays the stand-in. load() assigns the
    *  shell global, so the checks read globalThis.mdblib. parent and admin
    *  exist when the replica-set walk is skipped. The shell db is the one
    *  restored above. A failed check is a printed line. This section does
    *  not throw, and it does not reload a library that already has for().
    */
   banner('8. Real mdblib on the shell client');
   explain(`
   Use case: load mdblib.js and check name, identity, the lexical trap, a
   shared snapshot, scope, serverVer, fCV, host, hostInfo, serverCmdLineOpts,
   serverStatus, isAtlasPlatform, pid, nonce, bsonMax, maxMessageSizeBytes,
   maxWriteBatchSize, stats, collStats, databases, collections, and catalog
   on the shell client.
   parent and admin are siblings. Read pass or fail on each line.
   Restriction: shell hello() and stats() stay synchronous, so this section
   does not repeat section 5. Section 5's overlap stays on the stand-in.
   On a shared tier a hidden admin or system.version passes when the
   siblings agree. A local server still requires those names.
   A missing file skips the checks. An already loaded library stays loaded.
   `);

   let realFails = 0;
   function check(label, ok, detail) {
      if (!ok) realFails++;
      const tail = detail == null || detail === '' ? '' : ` — ${detail}`;
      console.log(`${ok ? 'pass' : 'fail'}  ${label}${tail}`);
   }
   function call(fn) {
      try {
         return { "ok": true, "value": fn() };
      } catch (e) {
         return { "ok": false, "error": scrub(e && (e.errmsg || e.message) || e) };
      }
   }

   let real = globalThis.mdblib;
   const alreadyLoaded = !!(real && typeof real.for === 'function');
   if (!alreadyLoaded) {
      let file = null;
      try {
         const dirs = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
         const dir = dirs.find(path => path && fs.existsSync(`${path}/mdblib.js`));
         if (dir) file = `${dir}/mdblib.js`;
      } catch (_) {
         file = null;
      }
      if (!file) {
         console.log('skip  mdblib.js was not on $MDBLIB, ~/.mongodb, or the working directory');
         real = null;
      } else {
         try {
            load(file);
            real = globalThis.mdblib;
         } catch (e) {
            console.log(`skip  load of mdblib.js failed: ${scrub(e && (e.errmsg || e.message) || e)}`);
            real = null;
         }
      }
   }

   if (real && typeof real.for === 'function') {
      let parentFacade = null;
      let adminFacade = null;
      const made = call(() => {
         parentFacade = real.for(parent);
         adminFacade = real.for(admin);
      });
      if (!made.ok) {
         check('mdblib.for(handle)', false, made.error);
      } else {
         const parentName = call(() => parentFacade.name());
         const adminName = call(() => adminFacade.name());
         check(
            'for(parent).name() is the shell database',
            parentName.ok && parentName.value === parent.getName(),
            parentName.ok ? parentName.value : parentName.error
         );
         check(
            'for(admin).name() is admin',
            adminName.ok && adminName.value === 'admin',
            adminName.ok ? adminName.value : adminName.error
         );

         const hasIdentity = typeof real.identity === 'function'
            && typeof parentFacade.identity === 'function'
            && typeof adminFacade.identity === 'function';
         if (!hasIdentity) {
            console.log('skip  this mdblib has for() and no identity()');
         } else {
            const freeParent = call(() => real.identity(parent));
            const freeAdmin = call(() => real.identity(admin));
            const freeShell = call(() => real.identity());
            const boundAdmin = call(() => adminFacade.identity());
            check(
               'identity(parent).dbName is the shell database',
               freeParent.ok && freeParent.value && freeParent.value.dbName === parent.getName(),
               freeParent.ok ? (freeParent.value && freeParent.value.dbName) : freeParent.error
            );
            check(
               'identity(admin).dbName is admin',
               freeAdmin.ok && freeAdmin.value && freeAdmin.value.dbName === 'admin',
               freeAdmin.ok ? (freeAdmin.value && freeAdmin.value.dbName) : freeAdmin.error
            );
            check(
               'identity() with no handle names the shell database',
               freeShell.ok && freeShell.value && freeShell.value.dbName === parent.getName(),
               freeShell.ok ? (freeShell.value && freeShell.value.dbName) : freeShell.error
            );
            let trapped = null;
            (function shadow() {
               const db = admin;
               void db;
               trapped = call(() => globalThis.mdblib.identity());
            })();
            const trapName = trapped && trapped.ok && trapped.value ? trapped.value.dbName : null;
            check(
               'identity() inside const db = admin still names the shell database',
               !!(trapped && trapped.ok && trapName === parent.getName()
                  && (parent.getName() === 'admin' || trapName !== 'admin')),
               trapped && trapped.ok ? trapName : (trapped && trapped.error)
            );
            check(
               'for(admin).identity().sameMongoAsParent',
               boundAdmin.ok && boundAdmin.value && boundAdmin.value.sameMongoAsParent === true,
               boundAdmin.ok ? String(boundAdmin.value && boundAdmin.value.sameMongoAsParent) : boundAdmin.error
            );
            const helloErr = [freeParent, freeAdmin, boundAdmin]
               .map(row => row && row.ok && row.value && row.value.error)
               .filter(Boolean);
            if (helloErr.length) {
               check('identity hello', false, helloErr.join('; '));
            } else if (freeParent.ok && freeAdmin.ok && freeParent.value && freeAdmin.value) {
               check(
                  'parent and admin identity me match',
                  freeParent.value.me === freeAdmin.value.me,
                  String(freeParent.value.me)
               );
            }
         }

         const hasSessionFacts = typeof parentFacade.serverVer === 'function'
            && typeof adminFacade.serverVer === 'function'
            && typeof parentFacade.fCV === 'function'
            && typeof adminFacade.fCV === 'function'
            && typeof parentFacade.host === 'function'
            && typeof adminFacade.host === 'function'
            && typeof parentFacade.isSharded === 'function'
            && typeof parentFacade.serverVerString === 'function';
         if (!hasSessionFacts) {
            console.log('skip  this mdblib has for() and no serverVer(), fCV(), or host()');
         } else {
            const verParent = call(() => parentFacade.serverVer());
            const verAdmin = call(() => adminFacade.serverVer());
            const floor = call(() => parentFacade.serverVer(4.4));
            const strParent = call(() => parentFacade.serverVerString());
            const strAdmin = call(() => adminFacade.serverVerString());
            const fcvParent = call(() => parentFacade.fCV());
            const fcvAdmin = call(() => adminFacade.fCV());
            const hostParent = call(() => parentFacade.host());
            const hostAdmin = call(() => adminFacade.host());
            const shardParent = call(() => parentFacade.isSharded());
            const shardAdmin = call(() => adminFacade.isSharded());
            check(
               'for(parent).serverVer() is a version number',
               verParent.ok && typeof verParent.value === 'number' && verParent.value > 0,
               verParent.ok ? String(verParent.value) : verParent.error
            );
            check(
               'for(admin).serverVer() matches the shell client',
               verParent.ok && verAdmin.ok && verParent.value === verAdmin.value,
               verAdmin.ok ? String(verAdmin.value) : verAdmin.error
            );
            check(
               'for(parent).serverVer(4.4) meets the library floor',
               floor.ok && floor.value === true,
               floor.ok ? String(floor.value) : floor.error
            );
            check(
               'serverVer strings match on the shell client',
               strParent.ok && strAdmin.ok && !!strParent.value && strParent.value === strAdmin.value,
               strParent.ok ? String(strParent.value) : strParent.error
            );
            check(
               'for(admin).fCV() matches the shell client',
               fcvParent.ok && fcvAdmin.ok
                  && typeof fcvParent.value === 'number' && fcvParent.value > 0
                  && fcvParent.value === fcvAdmin.value,
               fcvParent.ok ? String(fcvParent.value) : fcvParent.error
            );
            check(
               'for(admin).host() matches the shell client',
               hostParent.ok && hostAdmin.ok && !!hostParent.value && hostParent.value === hostAdmin.value,
               hostParent.ok ? String(hostParent.value) : hostParent.error
            );
            check(
               'for(admin).isSharded() matches the shell client',
               shardParent.ok && shardAdmin.ok && shardParent.value === shardAdmin.value,
               shardParent.ok ? String(shardParent.value) : shardParent.error
            );
            let trappedVer = null;
            (function shadowVer() {
               const db = admin;
               void db;
               trappedVer = call(() => serverVer());
            })();
            check(
               'serverVer() inside const db = admin still reads the shell client',
               !!(trappedVer && trappedVer.ok && verParent.ok && trappedVer.value === verParent.value),
               trappedVer && trappedVer.ok ? String(trappedVer.value) : (trappedVer && trappedVer.error)
            );
         }

         if (typeof parentFacade.hostInfo !== 'function' || typeof adminFacade.hostInfo !== 'function') {
            console.log('skip  this mdblib has for() and no hostInfo()');
         } else {
            function hostNameOf(doc) {
               return (doc && doc.system && doc.system.hostname) ? String(doc.system.hostname) : '';
            }
            const infoParent = call(() => parentFacade.hostInfo());
            const infoAdmin = call(() => adminFacade.hostInfo());
            const nameParent = infoParent.ok ? hostNameOf(infoParent.value) : '';
            const nameAdmin = infoAdmin.ok ? hostNameOf(infoAdmin.value) : '';
            const snapHost = call(() => parentFacade.host());
            const infoErr = [infoParent.error, infoAdmin.error].filter(Boolean).join('; ');
            check(
               'parent and admin hostInfo() share a hostname',
               infoParent.ok && infoAdmin.ok && !!nameParent && nameParent === nameAdmin,
               infoParent.ok && infoAdmin.ok ? (nameParent === nameAdmin ? 'match' : 'differ') : infoErr
            );
            check(
               'for(parent).hostInfo() matches host()',
               infoParent.ok && snapHost.ok && !!nameParent && nameParent === snapHost.value,
               infoParent.ok && snapHost.ok ? (nameParent === snapHost.value ? 'match' : 'differ') : (infoParent.error || snapHost.error)
            );
            let trappedInfo = null;
            (function shadowHostInfo() {
               const db = admin;
               void db;
               trappedInfo = call(() => hostInfo());
            })();
            const trappedName = trappedInfo && trappedInfo.ok ? hostNameOf(trappedInfo.value) : '';
            check(
               'hostInfo() inside const db = admin still reads the shell client',
               !!(trappedInfo && trappedInfo.ok && nameParent && trappedName === nameParent),
               trappedInfo && trappedInfo.ok ? (trappedName === nameParent ? 'match' : 'differ') : (trappedInfo && trappedInfo.error)
            );
         }

         if (typeof parentFacade.serverCmdLineOpts !== 'function' || typeof adminFacade.serverCmdLineOpts !== 'function') {
            console.log('skip  this mdblib has for() and no serverCmdLineOpts()');
         } else {
            function dbPathOf(doc) {
               const storage = doc && doc.parsed && doc.parsed.storage;
               return (storage && storage.dbPath != null) ? String(storage.dbPath) : '';
            }
            const optsParent = call(() => parentFacade.serverCmdLineOpts());
            const optsAdmin = call(() => adminFacade.serverCmdLineOpts());
            const pathParent = optsParent.ok ? dbPathOf(optsParent.value) : '';
            const pathAdmin = optsAdmin.ok ? dbPathOf(optsAdmin.value) : '';
            const optsErr = [optsParent.error, optsAdmin.error].filter(Boolean).join('; ');
            check(
               'parent and admin serverCmdLineOpts() share a dbPath',
               optsParent.ok && optsAdmin.ok && !!pathParent && pathParent === pathAdmin,
               optsParent.ok && optsAdmin.ok ? (pathParent === pathAdmin ? 'match' : 'differ') : optsErr
            );
            let trappedOpts = null;
            (function shadowCmdLine() {
               const db = admin;
               void db;
               trappedOpts = call(() => serverCmdLineOpts());
            })();
            const trappedPath = trappedOpts && trappedOpts.ok ? dbPathOf(trappedOpts.value) : '';
            check(
               'serverCmdLineOpts() inside const db = admin still reads the shell client',
               !!(trappedOpts && trappedOpts.ok && pathParent && trappedPath === pathParent),
               trappedOpts && trappedOpts.ok ? (trappedPath === pathParent ? 'match' : 'differ') : (trappedOpts && trappedOpts.error)
            );
         }

         if (typeof parentFacade.serverStatus !== 'function' || typeof adminFacade.serverStatus !== 'function') {
            console.log('skip  this mdblib has for() and no serverStatus()');
         } else {
            function statusProc(doc) {
               return (doc && doc.ok === 1 && doc.process != null) ? String(doc.process) : '';
            }
            function statusDenied(doc) {
               return !!(doc && doc.ok !== 1);
            }
            const statusParent = call(() => parentFacade.serverStatus());
            const statusAdmin = call(() => adminFacade.serverStatus());
            const procParent = statusParent.ok ? statusProc(statusParent.value) : '';
            const procAdmin = statusAdmin.ok ? statusProc(statusAdmin.value) : '';
            const deniedPair = statusParent.ok && statusAdmin.ok
               && statusDenied(statusParent.value) && statusDenied(statusAdmin.value);
            const statusErr = [statusParent.error, statusAdmin.error].filter(Boolean).join('; ');
            check(
               'parent and admin serverStatus() share a process',
               statusParent.ok && statusAdmin.ok && (
                  (!!procParent && procParent === procAdmin) || deniedPair
               ),
               deniedPair ? 'denied' : (procParent === procAdmin ? procParent : 'differ') || statusErr
            );
            let trappedStatus = null;
            (function shadowStatus() {
               const db = admin;
               void db;
               trappedStatus = call(() => serverStatus());
            })();
            const trappedProc = trappedStatus && trappedStatus.ok ? statusProc(trappedStatus.value) : '';
            const trappedDenied = trappedStatus && trappedStatus.ok && statusDenied(trappedStatus.value);
            const parentDenied = statusParent.ok && statusDenied(statusParent.value);
            check(
               'serverStatus() inside const db = admin still reads the shell client',
               !!(trappedStatus && trappedStatus.ok && (
                  (procParent && trappedProc === procParent) || (parentDenied && trappedDenied)
               )),
               trappedStatus && trappedStatus.ok
                  ? (trappedDenied ? 'denied' : trappedProc)
                  : (trappedStatus && trappedStatus.error)
            );
         }

         if (typeof parentFacade.isAtlasPlatform !== 'function' || typeof adminFacade.isAtlasPlatform !== 'function') {
            console.log('skip  this mdblib has for() and no isAtlasPlatform()');
         } else {
            const platParent = call(() => parentFacade.isAtlasPlatform());
            const platAdmin = call(() => adminFacade.isAtlasPlatform());
            const platSame = platParent.ok && platAdmin.ok && platParent.value === platAdmin.value;
            const platErr = [platParent.error, platAdmin.error].filter(Boolean).join('; ');
            check(
               'parent and admin isAtlasPlatform() share a platform',
               platSame,
               platSame ? String(platParent.value) : (platErr || 'differ')
            );
            const predParent = call(() => parentFacade.isAtlasPlatform('sharedTier'));
            const predAdmin = call(() => adminFacade.isAtlasPlatform('sharedTier'));
            const expectShared = platParent.ok && platParent.value === 'sharedTier';
            check(
               'isAtlasPlatform(sharedTier) matches the platform',
               predParent.ok && predAdmin.ok
                  && predParent.value === expectShared
                  && predAdmin.value === expectShared,
               predParent.ok ? String(predParent.value) : (predParent.error || predAdmin.error)
            );
            let trappedPlat = null;
            (function shadowPlatform() {
               const db = admin;
               void db;
               trappedPlat = call(() => isAtlasPlatform());
            })();
            check(
               'isAtlasPlatform() inside const db = admin still reads the shell client',
               !!(trappedPlat && trappedPlat.ok && platParent.ok && trappedPlat.value === platParent.value),
               trappedPlat && trappedPlat.ok ? String(trappedPlat.value) : (trappedPlat && trappedPlat.error)
            );
         }

         if (typeof parentFacade.pid !== 'function' || typeof adminFacade.pid !== 'function'
            || typeof parentFacade.nonce !== 'function' || typeof adminFacade.nonce !== 'function') {
            console.log('skip  this mdblib has for() and no pid() or nonce()');
         } else {
            const pidParent = call(() => parentFacade.pid());
            const pidAdmin = call(() => adminFacade.pid());
            const pidSame = pidParent.ok && pidAdmin.ok
               && Number.isFinite(pidParent.value) && pidParent.value === pidAdmin.value;
            check(
               'parent and admin pid() share a process id',
               pidSame,
               pidSame ? 'match' : 'differ'
            );
            const nonceParent = call(() => parentFacade.nonce());
            const nonceAdmin = call(() => adminFacade.nonce());
            const nonceSame = nonceParent.ok && nonceAdmin.ok
               && !!nonceParent.value && nonceParent.value === nonceAdmin.value;
            check(
               'parent and admin nonce() share a nonce',
               nonceSame,
               nonceSame ? 'match' : 'differ'
            );
            let trappedPid = null;
            let trappedNonce = null;
            (function shadowShellId() {
               const db = admin;
               void db;
               trappedPid = call(() => shellPid());
               trappedNonce = call(() => shellNonce());
            })();
            check(
               'shellPid() inside const db = admin still reads the shell client',
               !!(trappedPid && trappedPid.ok && pidSame && trappedPid.value === pidParent.value),
               trappedPid && trappedPid.ok
                  ? (trappedPid.value === pidParent.value ? 'match' : 'differ')
                  : (trappedPid && trappedPid.error)
            );
            check(
               'shellNonce() inside const db = admin still reads the shell client',
               !!(trappedNonce && trappedNonce.ok && nonceSame && trappedNonce.value === nonceParent.value),
               trappedNonce && trappedNonce.ok
                  ? (trappedNonce.value === nonceParent.value ? 'match' : 'differ')
                  : (trappedNonce && trappedNonce.error)
            );
         }

         if (typeof parentFacade.bsonMax !== 'function'
            || typeof parentFacade.maxMessageSizeBytes !== 'function'
            || typeof parentFacade.maxWriteBatchSize !== 'function'
            || typeof adminFacade.bsonMax !== 'function') {
            console.log('skip  this mdblib has for() and no BSON limits');
         } else {
            function limitTriple(facade) {
               return {
                  "bsonMax": facade.bsonMax(),
                  "maxMessageSizeBytes": facade.maxMessageSizeBytes(),
                  "maxWriteBatchSize": facade.maxWriteBatchSize()
               };
            }
            function limitText(doc) {
               return doc ? `${doc.bsonMax}/${doc.maxMessageSizeBytes}/${doc.maxWriteBatchSize}` : '';
            }
            function limitsOk(doc) {
               return !!(doc
                  && Number.isFinite(doc.bsonMax) && doc.bsonMax > 0
                  && Number.isFinite(doc.maxMessageSizeBytes) && doc.maxMessageSizeBytes > 0
                  && Number.isFinite(doc.maxWriteBatchSize) && doc.maxWriteBatchSize > 0);
            }
            const limParent = call(() => limitTriple(parentFacade));
            const limAdmin = call(() => limitTriple(adminFacade));
            const limSame = limParent.ok && limAdmin.ok && limitsOk(limParent.value)
               && limitText(limParent.value) === limitText(limAdmin.value);
            check(
               'parent and admin BSON limits match',
               limSame,
               limSame ? limitText(limParent.value) : 'differ'
            );
            let trappedLimits = null;
            (function shadowLimits() {
               const db = admin;
               void db;
               trappedLimits = call(() => bsonLimits());
            })();
            const trappedSame = trappedLimits && trappedLimits.ok && limSame
               && limitText(trappedLimits.value) === limitText(limParent.value);
            check(
               'bsonLimits() inside const db = admin still reads the shell client',
               !!trappedSame,
               trappedLimits && trappedLimits.ok
                  ? (trappedSame ? 'match' : 'differ')
                  : (trappedLimits && trappedLimits.error)
            );
         }

         if (typeof parentFacade.scope !== 'function' || typeof adminFacade.scope !== 'function') {
            console.log('skip  this mdblib has for() and no scope()');
         } else {
            const scopeParent = call(() => parentFacade.scope());
            const scopeAdmin = call(() => adminFacade.scope());
            if (!scopeParent.ok || !scopeAdmin.ok) {
               check('scope()', false, [scopeParent.error, scopeAdmin.error].filter(Boolean).join('; '));
            } else if (scopeParent.value && scopeParent.value.error && scopeAdmin.value && scopeAdmin.value.error) {
               check('scope()', false, `parent ${scopeParent.value.error}; admin ${scopeAdmin.value.error}`);
            } else {
               const parentScope = scopeParent.value || {};
               const adminScope = scopeAdmin.value || {};
               check(
                  'for(parent).scope().dbName is the shell database',
                  parentScope.dbName === parent.getName() && !parentScope.error,
                  parentScope.error || parentScope.dbName
               );
               check(
                  'for(admin).scope().dbName is admin',
                  adminScope.dbName === 'admin' && !adminScope.error,
                  adminScope.error || adminScope.dbName
               );
               check(
                  'for(parent).scope() read a collection count',
                  !parentScope.error && typeof parentScope.collections === 'number',
                  parentScope.error || String(parentScope.collections)
               );
               if (parent.getName() === 'admin') {
                  check(
                     'shell database is admin and both scopes name admin',
                     parentScope.dbName === 'admin' && adminScope.dbName === 'admin'
                  );
               } else {
                  check(
                     'scope dbNames differ',
                     parentScope.dbName !== adminScope.dbName,
                     `${parentScope.dbName} / ${adminScope.dbName}`
                  );
               }
            }
         }

         const hasStats = typeof parentFacade.stats === 'function'
            && typeof adminFacade.stats === 'function';
         if (!hasStats) {
            console.log('skip  this mdblib has for() and no stats()');
         } else {
            const statsParent = call(() => parentFacade.stats());
            const statsAdmin = call(() => adminFacade.stats());
            const parentDoc = statsParent.ok ? (statsParent.value || {}) : null;
            const adminDoc = statsAdmin.ok ? (statsAdmin.value || {}) : null;
            check(
               'for(parent).stats().name is the shell database',
               !!(parentDoc && parentDoc.name === parent.getName() && !parentDoc.statsError
                  && typeof parentDoc.dataSize === 'number'),
               statsParent.ok ? (parentDoc && (parentDoc.statsError || parentDoc.name)) : statsParent.error
            );
            check(
               'for(admin).stats().name is admin',
               !!(adminDoc && adminDoc.name === 'admin' && !adminDoc.statsError
                  && typeof adminDoc.dataSize === 'number'),
               statsAdmin.ok ? (adminDoc && (adminDoc.statsError || adminDoc.name)) : statsAdmin.error
            );
            if (parent.getName() === 'admin') {
               check(
                  'shell database is admin and both stats documents name admin',
                  !!(parentDoc && adminDoc && parentDoc.name === 'admin' && adminDoc.name === 'admin')
               );
            } else {
               check(
                  'stats names differ',
                  !!(parentDoc && adminDoc && parentDoc.name !== adminDoc.name),
                  `${parentDoc && parentDoc.name} / ${adminDoc && adminDoc.name}`
               );
            }
            let trappedStats = null;
            (function shadowStats() {
               const db = admin;
               void db;
               trappedStats = call(() => $stats());
            })();
            const trappedName = trappedStats && trappedStats.ok && trappedStats.value
               ? trappedStats.value.name : null;
            check(
               '$stats() inside const db = admin still names the shell database',
               !!(trappedStats && trappedStats.ok && trappedName === parent.getName()
                  && (parent.getName() === 'admin' || trappedName !== 'admin')),
               trappedStats && trappedStats.ok ? trappedName : (trappedStats && trappedStats.error)
            );
         }

         const sharedTier = call(() => (
            typeof hidesDbStatsFreeStorage === 'function' && hidesDbStatsFreeStorage(parent)
         )).value === true;
         if (typeof adminFacade.collStats !== 'function') {
            console.log('skip  this mdblib has for() and no collStats()');
         } else {
            let collDoc = null;
            let collError = null;
            try {
               collDoc = await adminFacade.collStats('system.version');
            } catch (e) {
               collError = scrub(e && (e.errmsg || e.message) || e);
            }
            const collNames = collDoc && Array.isArray(collDoc.name)
               ? collDoc.name.map(String)
               : (collDoc && collDoc.name != null ? [String(collDoc.name)] : []);
            const named = collNames.some(ns => ns === 'admin.system.version');
            const denial = collDoc && collDoc.statsError ? collDoc.statsError : collError;
            const serverDenied = /AtlasError|Unauthorized|not authorized|unauthorized/i.test(String(denial || ''));
            if (sharedTier && serverDenied && !named) {
               check(
                  'for(admin).collStats(system.version) returns the server denial',
                  !!(collDoc || collError),
                  denial
               );
            } else {
               check(
                  'for(admin).collStats(system.version) names admin.system.version',
                  !collError && !!collDoc && !collDoc.statsError && named,
                  collError || (collDoc && collDoc.statsError) || collNames.join(',') || 'no document'
               );
            }
         }

         const hasCatalog = typeof parentFacade.databases === 'function'
            && typeof adminFacade.databases === 'function'
            && typeof parentFacade.collections === 'function'
            && typeof adminFacade.collections === 'function'
            && typeof parentFacade.isReplSet === 'function'
            && typeof adminFacade.isReplSet === 'function';
         if (!hasCatalog) {
            console.log('skip  this mdblib has for() and no databases() or collections()');
         } else {
            const dbParent = call(() => parentFacade.databases());
            const dbAdmin = call(() => adminFacade.databases());
            const parentList = dbParent.ok && Array.isArray(dbParent.value) ? dbParent.value.slice().sort() : null;
            const adminList = dbAdmin.ok && Array.isArray(dbAdmin.value) ? dbAdmin.value.slice().sort() : null;
            const dbDetail = dbAdmin.ok ? (adminList ? adminList.join(',') : 'not a list') : dbAdmin.error;
            if (sharedTier) {
               check(
                  'for(admin).databases() omits admin, config, and local',
                  !!(adminList && ['admin', 'config', 'local'].every(name => adminList.indexOf(name) === -1)),
                  dbDetail
               );
            } else {
               check(
                  'for(admin).databases() includes admin',
                  !!(adminList && adminList.indexOf('admin') !== -1),
                  dbDetail
               );
            }
            check(
               'parent and admin databases() match on the shell client',
               !!(parentList && adminList && parentList.join('\n') === adminList.join('\n')),
               dbParent.ok ? (parentList ? String(parentList.length) : 'not a list') : dbParent.error
            );
            const replParent = call(() => parentFacade.isReplSet());
            const replAdmin = call(() => adminFacade.isReplSet());
            check(
               'for(admin).isReplSet() matches the shell client',
               replParent.ok && replAdmin.ok && replParent.value === replAdmin.value,
               replParent.ok ? String(replParent.value) : replParent.error
            );
            let trappedRepl = null;
            (function shadowRepl() {
               const db = admin;
               void db;
               trappedRepl = call(() => isReplSet());
            })();
            check(
               'isReplSet() inside const db = admin still reads the shell client',
               !!(trappedRepl && trappedRepl.ok && replParent.ok && trappedRepl.value === replParent.value),
               trappedRepl && trappedRepl.ok ? String(trappedRepl.value) : (trappedRepl && trappedRepl.error)
            );
            function collectionNames(rows) {
               return (Array.isArray(rows) ? rows : [])
                  .map(row => row && row.name)
                  .filter(name => typeof name === 'string')
                  .sort();
            }
            let parentCols = null;
            let adminCols = null;
            let parentColError = null;
            let adminColError = null;
            try {
               parentCols = collectionNames(await parentFacade.collections());
            } catch (e) {
               parentColError = scrub(e && (e.errmsg || e.message) || e);
            }
            try {
               adminCols = collectionNames(await adminFacade.collections());
            } catch (e) {
               adminColError = scrub(e && (e.errmsg || e.message) || e);
            }
            const adminHasNames = !!(adminCols && adminCols.length);
            const parentHasNames = !!(parentCols && parentCols.length);
            const listsReadable = !parentColError && !adminColError && !!parentCols && !!adminCols;
            if (!sharedTier) {
               check(
                  'for(admin).collections() includes system.version',
                  listsReadable && adminCols.indexOf('system.version') !== -1,
                  adminColError || (adminCols ? adminCols.join(',') : 'no list')
               );
            }
            if (parent.getName() === 'admin') {
               check(
                  'shell database is admin and both collection lists match',
                  listsReadable && parentCols.join('\n') === adminCols.join('\n')
               );
            } else if (!(listsReadable && !parentHasNames && !adminHasNames)) {
               check(
                  'parent and admin collection lists differ',
                  listsReadable && parentCols.join('\n') !== adminCols.join('\n'),
                  `${parentCols && parentCols.length} / ${adminCols && adminCols.length}`
               );
            }
            let trappedCols = null;
            let trappedColError = null;
            try {
               trappedCols = await (async function shadowCols() {
                  const db = admin;
                  void db;
                  return collectionNames(await fetchCollectionInfos());
               })();
            } catch (e) {
               trappedColError = scrub(e && (e.errmsg || e.message) || e);
            }
            check(
               'fetchCollectionInfos() inside const db = admin still lists the shell database',
               !trappedColError && !!trappedCols && !!parentCols
                  && trappedCols.join('\n') === parentCols.join('\n')
                  && (parent.getName() === 'admin' || !adminHasNames
                     || trappedCols.join('\n') !== adminCols.join('\n')),
               trappedColError || (trappedCols ? String(trappedCols.length) : 'no list')
            );
         }

         if (typeof parentFacade.catalog !== 'function' || typeof adminFacade.catalog !== 'function') {
            console.log('skip  this mdblib has for() and no catalog()');
         } else {
            function catalogKeys(snap) {
               const entries = snap && Array.isArray(snap.entries) ? snap.entries : [];
               return entries
                  .map(entry => (entry && entry.db && entry.name) ? `${entry.db}.${entry.name}` : '')
                  .filter(key => key)
                  .sort();
            }
            let parentCat = null;
            let adminCat = null;
            let parentCatError = null;
            let adminCatError = null;
            try {
               parentCat = await parentFacade.catalog();
            } catch (e) {
               parentCatError = scrub(e && (e.errmsg || e.message) || e);
            }
            try {
               adminCat = await adminFacade.catalog();
            } catch (e) {
               adminCatError = scrub(e && (e.errmsg || e.message) || e);
            }
            const parentBuilder = parentCat && parentCat.builder;
            const adminBuilder = adminCat && adminCat.builder;
            check(
               'parent and admin catalog() use the same builder',
               !parentCatError && !adminCatError && !!parentBuilder && parentBuilder === adminBuilder,
               parentCatError || adminCatError || `${parentBuilder} / ${adminBuilder}`
            );
            const parentKeys = catalogKeys(parentCat);
            const adminKeys = catalogKeys(adminCat);
            check(
               'parent and admin catalog() list the same namespaces',
               !parentCatError && !adminCatError
                  && parentKeys.join('\n') === adminKeys.join('\n'),
               parentCatError || adminCatError || String(parentKeys.length)
            );
            const verGate = call(() => parentFacade.serverVer('8.0'));
            const hidesSystem = verGate.ok && verGate.value === true;
            if (parentBuilder && parentBuilder !== 'legacy' && !hidesSystem) {
               check(
                  'catalog() includes admin.system.version',
                  parentKeys.indexOf('admin.system.version') !== -1,
                  parentBuilder
               );
            }
            let trappedCat = null;
            let trappedCatError = null;
            try {
               trappedCat = await (async function shadowCatalog() {
                  const db = admin;
                  void db;
                  return listCatalogSnapshot();
               })();
            } catch (e) {
               trappedCatError = scrub(e && (e.errmsg || e.message) || e);
            }
            const trappedBuilder = trappedCat && trappedCat.builder;
            const trappedKeys = catalogKeys(trappedCat);
            check(
               'listCatalogSnapshot() inside const db = admin still reads the shell client',
               !trappedCatError && trappedBuilder === parentBuilder
                  && trappedKeys.join('\n') === parentKeys.join('\n'),
               trappedCatError || `${trappedBuilder} / ${trappedKeys.length}`
            );
         }

         if (typeof parentFacade.snapshot !== 'function' || typeof adminFacade.snapshot !== 'function') {
            console.log('skip  this mdblib has for() and no snapshot()');
         } else {
            const snapParent = call(() => parentFacade.snapshot());
            const snapAdmin = call(() => adminFacade.snapshot());
            if (!snapParent.ok || !snapAdmin.ok) {
               check('shared snapshot', false, [snapParent.error, snapAdmin.error].filter(Boolean).join('; '));
            } else {
               const left = snapParent.value || {};
               const right = snapAdmin.value || {};
               const meLeft = left.helloDoc ? left.helloDoc.me : null;
               const meRight = right.helloDoc ? right.helloDoc.me : null;
               const hostLeft = left.hostname || null;
               const hostRight = right.hostname || null;
               const helloOk = !!(left.helloDoc && Object.keys(left.helloDoc).length) || !!hostLeft;
               const shared = helloOk && meLeft === meRight
                  && (hostLeft == null || hostRight == null || hostLeft === hostRight);
               check(
                  'parent and admin snapshots share the client hello',
                  shared,
                  helloOk ? `me ${meLeft}` : 'hello did not return a document'
               );
               check(
                  'snapshot does not store scope counts',
                  left.collections == null && left.objects == null
                     && right.collections == null && right.objects == null
               );
            }
         }
      }
      console.log(`\n${realFails} ${realFails === 1 ? 'fail' : 'fails'}`);
   } else if (real) {
      console.log('skip  loaded mdblib has no for()');
   }

   console.log('Real shell hello() is synchronous. Section 5 overlap stays on the stand-in.');

   banner('done');
})();

// EOF
