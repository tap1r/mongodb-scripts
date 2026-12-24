// SPDX-License-Identifier: MIT
(() => {
   /*
    *  Name: "rtt.js"
    *  Version: "0.3.4"
    *  Description: "reports application round trip time latency"
    *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
    *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
    *
    *  Legacy archive line: v0.3.0 is the snapshot for this script. mongosh-only
    *  (incompatible with legacy mongo); still the demarked version for the
    *  whole-tree freeze. Further feature work (TODOs) targets mongosh; see
    *  ROADMAP.md → Legacy mongo shell retirement.
    *
    *  Notes:
    *  - mongosh only
    *  - Reports on all discoverable servers only
    *  - Supports mongos, replica sets and direct modes
    *  - printed roundTripTime can stick after a failed RTT ping (NODE-7859)
    *
    *  TODOs:
    *  - TBA
    */

   // Syntax: mongosh [connection options] [--quiet] [-f|--file] </path/to/>rtt.js

   const __script = { "name": "rtt.js", "version": "0.3.4" };
   if (typeof driverMongoClient !== 'function') {
      /*
       *  Client options come from mdblib driverMongoClient.
       *  Search path matches the other loaders.
       */
      if (typeof __lib !== 'undefined') {
         throw new Error('mdblib.js is loaded and has no driverMongoClient');
      }
      const name = 'mdblib.js';
      const dirs = [process.env.MDBLIB, `${process.env.HOME}/.mongodb`, '.'];
      const dir = dirs.find(path => path && fs.existsSync(`${path}/${name}`));
      if (!dir) throw new Error(`${name} was not on $MDBLIB, ~/.mongodb, or the working directory`);
      load(`${dir}/${name}`);
      if (typeof driverMongoClient !== 'function') {
         throw new Error('mdblib.js has no driverMongoClient');
      }
   }
   const banner = `\n\x1b[33m#### Running script ${__script.name} v${__script.version} on shell v${version()}\x1b[0m\n`;
   console.clear();
   console.log(banner);

   function isSharded() {
      /*
       *  is mongos process
       */
      return db.hello().msg === 'isdbgrid';
   }

   function mongoOptions() {
      /*
       *  returns MongoClient() options to construct new connections.
       *  driverMongoClient is the mdblib lookup. A miss has no shell
       *  substitute for these options.
       */
      const client = driverMongoClient(db);
      const options = client && client.options;
      if (!options) throw new Error('driver client options are not available');
      const {
         username = null,
         password = null,
         'source': authSource = 'admin',
         'mechanism': authMech = 'DEFAULT'
      } = options.credentials ?? {};
      const {
         compressors = ['none'],
         tls = false
      } = options;

      return [username, password, authSource, authMech, compressors, tls];
   }

   function discoverMongos() {
      /*
       *  returns an array of available mongos instances attached to the sharded cluster
       */
      let mongos = [];
      const namespace = db.getSiblingDB('config').getCollection('mongos');
      const options = {
         "allowDiskUse": true,
         "readConcern": { "level": "local" },
         "comment": "Discovering living mongos process"
      };
      const offsetMS = 60000; // 1min
      const pipeline = [
         { "$match": {
            "$expr": {
               "$gte": ["$ping", { "$subtract": ["$$NOW", offsetMS] }]
         } } },
         { "$project": {
            "_id": 0,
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
         mongos = namespace.aggregate(pipeline, options).toArray();
      }
      catch(e) {
         console.log('Lack the ability to discover mongos:', e);
      }

      return mongos.map(({ host }) => host);
   }

   function mongosSeededURI(seedList = []) {
      /*
       *  return the seeded URI.
       *  Driver credentials are plaintext. Encode them once. Do not
       *  decode first: a literal % in the password is part of the secret.
       *  Do not log the URI.
       */
      const [username, password, authSource, authMech, compressors, tls] = mongoOptions();
      const hosts = seedList.toString();
      const query = `tls=${tls}&compressors=${compressors}`;
      if (username === null) return `mongodb://${hosts}/?${query}`;
      let userinfo = encodeURIComponent(String(username));
      if (password !== '' && password != null) userinfo += `:${encodeURIComponent(String(password))}`;
      return `mongodb://${userinfo}@${hosts}/?${query}&authSource=${encodeURIComponent(String(authSource))}&authMechanism=${encodeURIComponent(String(authMech))}`;
   }

   function servers() {
      /*
       *  return the topology object from the mongosh private class
       */
      // return db.getMongo().__serviceProvider.mongoClient.topology.s.description.servers;
      // updated for the new mongosh private methods
      return db._mongo._instanceState.initialServiceProvider.getTopologyDescription().servers;
   }

   function latency(rtt) {
      /*
       *  rtt in ms to 0 decimal places
       */
      return Intl.NumberFormat('en', {
         "minimumIntegerDigits": 1,
         "minimumFractionDigits": 0,
         "maximumFractionDigits": 0,
         "style": "unit",
         "unit": "millisecond",
         "unitDisplay": "short"
      }).format(rtt);
   }

   if (isSharded()) {
      db = connect(mongosSeededURI(discoverMongos()));
   }

   // fragile on IPv6
   const me = db.runCommand({ "whatsmyuri": 1 }).you.match(/^(?<src>.+)\:(?:\d+)$/).groups.src;
   /*
    *  roundTripTime is the Node driver's ServerDescription average.
    *  A streaming monitor (MongoDB 4.4+) records RTTPinger.latestRtt on
    *  each successful hello. NODE-7859: one rejected connect() or hello
    *  drops the pinger without rescheduling, so this average stays on the
    *  last good sample until the process restarts.
    *  https://jira.mongodb.org/browse/NODE-7859
    */
   for ([host, { 'roundTripTime': rtt } = {}] of servers().entries()) {
      console.log(`Application latency from ${me} to ${host} = ${latency(rtt)}`);
   }

   console.log('');
})();

// EOF
