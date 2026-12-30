const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Only a fully written and verified sibling can replace a user-selected export.
// Automated backups have no overwrite confirmation, so publish them exclusively.
async function writeExportFile(fs, target, text, { unique = false } = {}) {
  const dir = path.dirname(target);
  const staged = path.join(dir, '.qishi-' + randomUUID() + '.tmp');
  const bytes = Buffer.from(text, 'utf8');
  const handle = await fs.open(staged, 'wx', 0o600);
  let renamed = false;
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!(await fs.readFile(staged)).equals(bytes)) throw new Error('文件写入校验失败');
    if (!unique) {
      await fs.rename(staged, target);
      renamed = true;
      return target;
    }
    const { name, ext } = path.parse(target);
    for (let n = 0; n < 1000; n++) {
      const candidate = n ? path.join(dir, name + '-' + n + ext) : target;
      try {
        await fs.link(staged, candidate);
        return candidate;
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
      }
    }
    throw new Error('同名备份过多，请稍后重试');
  } finally {
    // Never turn a successful publication into an apparent failure on cleanup.
    if (!renamed) await fs.unlink(staged).catch(() => {});
  }
}

module.exports = { writeExportFile };
