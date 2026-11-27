'use strict';
/** Picks the memory provider for the OS the extension runs on (the remote host in remote sessions). */
function getProvider(platform = process.platform) {
  switch (platform) {
    case 'linux': return require('./linux');
    case 'darwin': return require('./darwin');
    case 'win32': return require('./win32');
    default: return null;
  }
}

module.exports = { getProvider };
