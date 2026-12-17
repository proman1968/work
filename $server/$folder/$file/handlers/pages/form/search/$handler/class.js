export default {
  async allowUse($context) {
    const storage = $context?.storage_folder;
    if (!storage)
      return false;
    const st = storage.stat;
    if (st && typeof st.isDirectory === 'function')
      return st.isDirectory();
    const dir = storage.real_dir || storage.dir;
    if (!dir)
      return false;
    try {
      const fs = await import('node:fs');
      return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    }
    catch {
      return false;
    }
  },
};
