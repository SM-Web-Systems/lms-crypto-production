const { PassThrough, Writable } = require('node:stream');
const tar = require('tar-modern');

function extract(options, files) {
  if (options.file || options.input) return tar.extract(options, files);

  // Expo prebuild and EAS project creation pipe into the node-tar 7 API.
  const input = new PassThrough();
  const extraction = tar.extract({ ...options, input }, files);
  const output = new Writable({
    write(chunk, encoding, callback) { input.write(chunk, encoding, callback); },
    final(callback) {
      input.end();
      extraction.then(() => callback(), callback);
    },
    destroy(error, callback) {
      input.destroy();
      callback(error);
    },
  });
  void extraction.catch(error => output.destroy(error));
  return output;
}

module.exports = { ...tar, extract, x: extract };
