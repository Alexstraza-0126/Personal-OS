const { parentPort, workerData } = require('node:worker_threads');
const { parseFile } = require('./parsers.cjs');
parseFile(workerData.path, workerData.options, message => parentPort.postMessage({ progress: message }))
  .then(result => parentPort.postMessage({ result }))
  .catch(error => parentPort.postMessage({ error: error.name === 'PasswordException' ? 'PDF 已加密，请提供解密后的副本' : String(error.message).slice(0, 400) }));
