// SPDX-License-Identifier: MIT
/*
 *  Name: "oplogchurn.js"
 *  Version: "0.5.22"
 *  Description: "measure current oplog churn rate"
 *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
 *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
 *
 *  Legacy archive line: v0.5.22 (with mdblib.js ≥ 0.15.8) is the dual-shell
 *  (legacy mongo 4.4+ / mongosh) adequacy snapshot for this script. Further
 *  feature work (TTY-guard console.clear, Atlas M0 oplog/hostInfo) targets
 *  mongosh; see ROADMAP.md → Legacy mongo shell retirement.
 *  Pair with the matching mdblib from the same freeze when archiving.
 */

// Usage: "[mongo|mongosh] [connection options] [--quiet] [-f|--file] </path/to/>oplogchurn.js"

/*
 *  Custom parameters:
 *  [mongo|mongosh] [connection options] [--quiet] --eval "var intervalHrs = 1;" [-f|--file] </path/to/>oplogchurn.js
 */

(() => {
   /*
    *  Load helper mdblib.js (https://github.com/tap1r/mongodb-scripts/blob/master/src/mdblib.js)
    *  Save libs to the $MDBLIB or valid search path
    */
   const __script = { "name": "oplogchurn.js", "version": "0.5.22" };
   if (typeof __lib === 'undefined') {
      /*
       *  Load helper library mdblib.js
       */
      let __lib = { "name": "mdblib.js", "paths": null, "path": null };
      if (typeof _getEnv !== 'undefined') { // newer legacy shell _getEnv() method
         __lib.paths = [_getEnv('MDBLIB'), `${_getEnv('HOME')}/.mongodb`, '.'];
         __lib.path = `${__lib.paths.find(path => fileExists(`${path}/${__lib.name}`))}/${__lib.name}`;
      } else if (typeof process !== 'undefined') { // mongosh process.env attribute
         __lib.paths = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
         __lib.path = `${__lib.paths.find(path => fs.existsSync(`${path}/${__lib.name}`))}/${__lib.name}`;
      } else {
         print(`[WARN] Legacy shell methods detected, must load ${__lib.name} from the current working directory`);
         __lib.path = __lib.name;
      }
      load(__lib.path);
   }
   let __comment = `#### Running script ${__script.name} v${__script.version}`;
   __comment += ` with ${__lib.name} v${__lib.version}`;
   __comment += ` on shell v${version()}`;
   console.clear();
   console.log(`\n\n[yellow]${__comment}[/]`);
})();

(() => {
   /*
    *  Global defaults
    */

   // set interval in hours
   if (typeof intervalHrs === 'undefined') intervalHrs = 1;

   // formatting preferences
   if (typeof termWidth === 'undefined') termWidth = 62;
   if (typeof columnWidth === 'undefined') columnWidth = 25;
   if (typeof rowHeader === 'undefined') rowHeader = 36;

   // connection preferences
   if (typeof readPref === 'undefined') {
      readPref = (hello().secondary === false)
               ? 'primaryPreferred'
               : 'secondaryPreferred';
   }

   function tsSeconds(ts) {
      /*
       *  Extract seconds from a BSON Timestamp (mongosh or legacy)
       */
      if (ts == null) return null;
      if (typeof ts.t === 'number') return ts.t;
      if (typeof ts.getHighBits === 'function') return ts.getHighBits();
      return null;
   }

   function formatHrs(hrs) {
      const n = +Number(hrs).toFixed(2);
      return `${n} hr${n === 1 ? '' : 's'}`;
   }

   function main() {
      /*
       *  main
       */
      let opSize = 0, docs = 0, firstTs = null, lastTs = null;
      const date = new Date();
      const scaled = new AutoFactor();
      const t2 = Math.floor(date.getTime() / 1000), // end timestamp
         d2 = date.toISOString(), // end datetime
         t1 = Math.floor(date.setHours(date.getHours() - intervalHrs) / 1000), // start timestamp
         d1 = date.toISOString(), // start datetime
         $match = isMongosh() // MONGOSH-930
                ? { "$match": {
                     "ts": {
                        "$gt": Timestamp({ "t": t1, "i": 0 }),
                        "$lte": Timestamp({ "t": t2, "i": 0 })
                  } } }
                : { "$match": {
                     "ts": {
                        "$gt": Timestamp(t1, 0),
                        "$lte": Timestamp(t2, 0)
                  } } },
         $group = {
            "$group": {
               "_id": null,
               "_bsonDataSize": { "$sum": { "$bsonSize": "$$ROOT" } },
               "_documentCount": { "$sum": 1 },
               "_firstTs": { "$min": "$ts" },
               "_lastTs": { "$max": "$ts" }
         } },
         // strip synthetic $group _id server-side before returning to the client
         $project = { "$unset": "_id" };
      const pipeline = serverVer(4.4)
                     ? [$match, $group, $project]
                     : [$match];
      const options = {
         "allowDiskUse": true,
         "cursor": { "batchSize": 0 },
         "readConcern": { "level": "local" },
         "comment": "Calculating oplog size via oplogchurn.js v0.5.22"
      };
      // Per-command RP only — slaveOk/setReadPref reconnects mongosh and is
      // denied on Atlas shared tiers. Legacy mongo: cursor.readPref().
      if (isMongosh())
         options.readPreference = { "mode": readPref };

      const oplog = db.getSiblingDB('local').getCollection('oplog.rs');
      const oplogCursor = () => {
         const cursor = oplog.aggregate(pipeline, options);
         if (!isMongosh() && typeof cursor.readPref === 'function')
            cursor.readPref(readPref);
         return cursor;
      };

      if (serverVer(4.4)) {
         ([{
            '_bsonDataSize': opSize = 0,
            '_documentCount': docs = 0,
            '_firstTs': firstTs = null,
            '_lastTs': lastTs = null
         } = {}] = oplogCursor().toArray());
      } else {
         console.log('\n[R]Warning: Using the legacy client side calculation technique[/]');
         oplogCursor().forEach(op => {
            opSize += bsonsize(op);
            docs++;
            const sec = tsSeconds(op.ts);
            if (sec == null) return;
            if (firstTs == null || sec < tsSeconds(firstTs)) firstTs = op.ts;
            if (lastTs == null || sec > tsSeconds(lastTs)) lastTs = op.ts;
         });
      }

      // Observed window from matched oplog entries (not the requested intervalHrs)
      const firstSec = tsSeconds(firstTs);
      const lastSec = tsSeconds(lastTs);
      const observedSecs = (docs > 0 && firstSec != null && lastSec != null)
                         ? Math.max(lastSec - firstSec, 1) // same-second batches still count as 1s
                         : 0;
      const observedHrs = observedSecs / 3600;
      const churnHrs = observedHrs > 0 ? observedHrs : intervalHrs;

      // Host info & oplog storage stats
      const { 'system': { hostname = 'unknown' } = {} } = hostInfo();
      const { 'parsed': { 'storage': { dbPath = 'unknown' } = {} } = {} } = db.serverCmdLineOpts();
      const {
         dataSize: size = 0,
         storageSize = 0,
         freeStorageSize: blocksFree = 0,
         internalPageSize = 4096
      } = $collStats('local', 'oplog.rs') || {};
      // $collStats may report "mixed" on multi-node aggregates; fall back to 4KiB
      const overhead = (typeof internalPageSize === 'number') ? internalPageSize : 4096;
      const ratio = +((size / (storageSize - blocksFree - overhead)).toFixed(2));
      const intervalDataSize = scaled.format(opSize);
      const intervalStorageSize = scaled.format(opSize / ratio);
      const oplogChurn = scaled.format(opSize / ratio / churnHrs);

      // Print results
      console.log('\n');
      console.log(`[y]${'═'.repeat(termWidth)}[/]`);
      console.log(`[g]Hostname:[/] ${hostname.padStart(termWidth - 'Hostname: '.length)}`);
      console.log(`[g]dbPath:[/] ${dbPath.padStart(termWidth - 'dbPath: '.length)}`);
      console.log(`[y]${'━'.repeat(termWidth)}[/]`);
      console.log(`[g]${'Start time:'.padEnd(rowHeader)}[/] ${d1.padStart(columnWidth)}`);
      console.log(`[g]${'End time:'.padEnd(rowHeader)}[/] ${d2.padStart(columnWidth)}`);
      console.log(`[g]${'Requested interval:'.padEnd(rowHeader)}[/] ${formatHrs(intervalHrs).padStart(columnWidth)}`);
      console.log(`[g]${'Observed interval:'.padEnd(rowHeader)}[/] ${formatHrs(observedHrs).padStart(columnWidth)}`);
      console.log(`[g]${'Average oplog compression ratio:'.padEnd(rowHeader)}[/] ${`${ratio}:1`.padStart(columnWidth)}`);
      console.log(`[g]${'Interval document count:'.padEnd(rowHeader)}[/] ${docs.toString().padStart(columnWidth)}`);
      console.log(`[g]${'Interval data size:'.padEnd(rowHeader)}[/] ${`${intervalDataSize}`.padStart(columnWidth)}`);
      console.log(`[g]${'Estimated interval storage size:'.padEnd(rowHeader)}[/] ${`${intervalStorageSize}`.padStart(columnWidth)}`);
      console.log(`[y]${'━'.repeat(termWidth)}[/]`);
      console.log(`[g]${'Estimated current oplog data churn:'.padEnd(rowHeader)}[/] ${`${oplogChurn}/hr`.padStart(columnWidth)}`);
      console.log(`[y]${'═'.repeat(termWidth)}[/]`);
      console.log('\n');
   }

   if (!isReplSet()) {
      console.log('\n');
      console.log('\t[R]Host is not a replica set member....exiting![/]');
      console.log('\n');
   } else main();
})();

// EOF
