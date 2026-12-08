// SPDX-License-Identifier: MIT
/*
 *  Name: "latency.js"
 *  Version: "0.5.0"
 *  Description: "Driver and network latency telemetry PoC"
 *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
 *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
 *
 *  Dual-shell snapshot: legacy/mongo-shell (v0.4.9). This file is mongosh-only.
 *
 *  Notes:
 *  - synthetic slow op via $function + sleep (javascriptEnabled; unsupported
 *    on Atlas Flex).
 *  - getLog("global") + EJSON.parse to recover durationMillis.
 *    A log line that does not carry this comment throws. It is not
 *    reported as a server time of 0 - slowms.
 */

// Usage: mongosh [connection options] [--quiet] [-f|--file] </path/to/>latency.js

// Example: mongosh --host "replset/localhost" --quiet latency.js

(() => {
   /*
    *  main
    */
   const __script = { "name": "latency.js", "version": "0.5.0" };
   if (typeof __lib === 'undefined') {
      /*
       *  Load helper library mdblib.js
       */
      let __lib = { "name": "mdblib.js", "paths": null, "path": null };
      __lib.paths = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
      __lib.path = `${__lib.paths.find(path => fs.existsSync(`${path}/${__lib.name}`))}/${__lib.name}`;
      load(__lib.path);
   }
   console.log(`\n[yellow]#### Running script ${__script.name} v${__script.version} with ${__lib.name} v${__lib.version} on shell v${version()}[/]`);

   const filter = `Synthetic slow operation ${UUID()} from ${Date.now()}`;
   const options = {
      "comment": filter,
      "cursor": { "batchSize": 1 },
      "readConcern": { "level": "local" }
   };
   let t0, t1, t2, t3;
   try {
      var { slowms = 100 } = db.getSiblingDB('admin').getProfilingStatus();
   } catch(error) {
      var slowms = 200;
      // console.log('\x1b[31m[WARN] failed to acquire the slowms threshold:\x1b[0m', error);
      console.log(`[red][WARN] defaulting slowms to ${slowms}ms[/]`);
   }

   const pipeline = [
      { "$currentOp": {} },
      { "$limit": 1 },
      { "$project": {
         "_id": 0,
         "slowms": {
            "$function": { // unsupported on Flex tier
               "body": `function(ms) { sleep(ms) }`,
               "args": [slowms],
               "lang": "js"
      } } } }
   ];

   const {
      'me': hostname,
      primary,
      'tags': {
         workloadType = '-',
         availabilityZone = '-',
         diskState = '-',
         nodeType = '-',
         provider = '-',
         region = '-'
      } = {} } = db.hello();

   const role = (primary == hostname) ? 'Primary' : 'Secondary';
   try {
      var { 'process': procType = 'unknown' } = db.serverStatus(
         { // multiversion compatible
            "none": true, // 8.3 feature: exclude all optional fields, then opt-in
            "activeIndexBuilds": false,
            "asserts": false,
            "batchedDeletes": false,
            "bucketCatalog": false,
            "catalogStats": false,
            "changeStreamPreImages": false,
            "collectionCatalog": false,
            "connections": false,
            "defaultRWConcern": false,
            "directShardConnections": false,
            "electionMetrics": false,
            "encryptionAtRest": false,
            "extra_info": false,
            "featureCompatibilityVersion": false,
            "fle": false,
            "flowControl": false,
            "ftdcCollectionMetrics": false,
            "globalLock": false,
            "health": false,
            "hedgingMetrics": false,
            "indexBuilds": false,
            "indexBulkBuilder": false,
            "indexStats": false,
            "internalTransactions": false,
            "latchAnalysis": false,
            "locks": false,
            "lockContentionMetrics": false,
            "logicalSessionRecordCache": false,
            "mem": false,
            "metrics": false,
            "mirroredReads": false,
            "network": false,
            "opLatencies": false,
            "opReadConcernCounters": false,
            "opWorkingTime": false,
            "opWriteConcernCounters": false,
            "opcounters": false,
            "opcountersRepl": false,
            "oplogTruncation": false,
            "oplogTruncationThread": false,
            "planCache": false,
            "profiler": false,
            "queryAnalyzers": false,
            "querySettings": false,
            "queryStats": false,
            "queues": false,
            "readConcernCounters": false,
            "readPreferenceCounters": false,
            "recoveryOplogApplier": false,
            "repl": false,
            "scramCache": false,
            "security": false,
            "sharding": false,
            "shardingStatistics": false,
            "shardedIndexConsistency": false,
            "shardSplits": false,
            "spillWiredTiger": false,
            "storageEngine": false,
            "tcmalloc": false,
            "trafficRecording": false,
            "transactions": false,
            "transportSecurity": false,
            "twoPhaseCommitCoordinator": false,
            "watchdog": false,
            "wiredTiger": false,
            "writeBacksQueued": false
         }
      );
   } catch(error) {
      var procType = 'unknown';
      console.log('[red][WARN] failed to acquire the process type:[/]', error);
   }

   t0 = Date.now();
   try {
      // add server check for security.javascriptEnabled startup option
      db.getSiblingDB('admin').aggregate(pipeline, options).toArray();
   } catch(error) {
      console.log('Synthetic slow query failed');
      throw error;
   } finally {
      t1 = Date.now();
   }

   const logResult = db.adminCommand({ "getLog": "global" });
   const durations = (logResult.log || []).flatMap(line => {
      let doc;
      try { doc = EJSON.parse(line); }
      catch (_) { return []; }
      const comment = doc?.attr?.command?.comment;
      const durationMillis = doc?.attr?.durationMillis;
      if (comment != filter || typeof durationMillis !== 'number') return [];
      return [durationMillis];
   });
   if (!durations.length)
      throw new Error(`${__script.name}: slow op was not found in the global log`);
   const durationMillis = durations[0];

   t2 = Date.now();
   try {
      var { 'ok': ping = 0 } = db.adminCommand({ "ping": 1 });
   } catch(error) {
      console.error('SDAM ping failed');
      throw error;
   } finally {
      t3 = Date.now();
      if (!ping) throw new Error();
   }

   const timestamp = new Date().toISOString();
   const totalTime = t1 - t0;
   const rtt = t3 - t2;
   const serverTime = durationMillis - slowms;
   const driverTime = totalTime - durationMillis - rtt;

   function paintMeasure(text) {
      const value = String(text);
      const match = /^(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(.*)$/i.exec(value);
      if (!match)
         return paintRole('measure', value, tableStyle);
      if (!match[2])
         return paintRole('measure', match[1], tableStyle);
      return paintRole('measure', match[1], tableStyle) + paintRole('unit', match[2], tableStyle);
   }

   renderTable([
      {
         "title": 'metrics',
         "rows": [
            ['Host', hostname],
            ['Process', procType],
            ['Role', role],
            ['Cloud provider', provider],
            ['Cloud region', region],
            ['Availability zone', availabilityZone],
            ['Disk state', diskState],
            ['Workload type', workloadType],
            ['Node type', nodeType],
            ['Timestamp', timestamp],
            ['Delay factor (slowms)', paintMeasure(`${slowms} ms`)],
            ['Total measurement time', paintMeasure(`${totalTime} ms`)]
         ]
      },
      {
         "title": 'latency',
         "rows": [
            ['Server execution time', paintMeasure(`${serverTime} ms`)],
            ['Network latency (RTT)', paintMeasure(`${rtt} ms`)],
            ['Driver execution time', paintMeasure(`${driverTime} ms`)]
         ]
      }
   ], tableStyle);
})();

// EOF
