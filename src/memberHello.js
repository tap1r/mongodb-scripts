// SPDX-License-Identifier: MIT
(async() => {
   /*
    *  Name: "memberHello.js"
    *  Version: "0.1.0"
    *  Description: "hello identity of the connected member"
    *  Disclaimer: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/DISCLAIMER.md"
    *  Authors: ["tap1r <luke.prochazka@gmail.com>"]
    *  Guide: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/mongosh-scripting-guide.md"
    *  Roadmap: "https://raw.githubusercontent.com/tap1r/mongodb-scripts/master/ROADMAP.md" (required context)
    *
    *  Notes:
    *  - mongosh only
    *  - discovery.js loads this as the per-member example
    *  - hello() on the current connection. No member list, no child Mongo
    *  - mongosh load() returns true. The object is __memberHelloLast
    *  - --file prints the object. load() stays quiet
    */

   // Usage: mongosh [connection options] [--quiet] [-f|--file] </path/to/>memberHello.js

   const __script = { "name": "memberHello.js", "version": "0.1.0" };

   function isMemberHelloCliFile() {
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
      return files.some(f => /(^|[\\/])memberHello\.js$/i.test(String(f)));
   }

   async function settle(value) {
      if (value && typeof value.then === 'function') return await value;
      return value;
   }

   async function readHello() {
      /*
       *  One hello on this connection. Do not pass maxAwaitTimeMS.
       */
      if (typeof db === 'undefined') throw new Error('memberHello.js: no connected database');
      let doc;
      if (typeof db.hello === 'function') doc = db.hello();
      else doc = db.adminCommand({ "hello": 1 });
      doc = await settle(doc);
      return (doc && typeof doc === 'object') ? doc : {};
   }

   function identity(doc) {
      const me = (doc && doc.me != null) ? String(doc.me) : null;
      const setName = (doc && doc.setName != null) ? String(doc.setName) : null;
      const msg = (doc && doc.msg != null) ? String(doc.msg) : null;
      return {
         "name": __script.name,
         "version": __script.version,
         "me": me,
         "setName": setName,
         "msg": msg,
         "isWritablePrimary": !!(doc && (doc.isWritablePrimary === true || doc.ismaster === true)),
         "secondary": !!(doc && doc.secondary === true),
         "hidden": !!(doc && doc.hidden === true)
      };
   }

   const result = identity(await readHello());
   // mongosh load() awaits the file and returns true. Callers read this.
   // An async IIFE is strict, so a bare assignment does not create a global.
   globalThis.__memberHelloLast = result;
   if (isMemberHelloCliFile()) console.log(result);
   return result;
})();

// EOF
