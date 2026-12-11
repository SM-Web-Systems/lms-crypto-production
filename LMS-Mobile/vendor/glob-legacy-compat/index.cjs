const { glob, globSync, hasMagic } = require('glob-modern');

function legacyGlob(pattern, options, callback) {
  if (typeof options === 'function') return legacyGlob(pattern, {}, options);
  const matches = glob(pattern, options);
  if (callback) {
    void matches.then(files => callback(null, files), error => callback(error));
    return;
  }
  return matches;
}

legacyGlob.sync = globSync;
legacyGlob.hasMagic = hasMagic;
module.exports = legacyGlob;
