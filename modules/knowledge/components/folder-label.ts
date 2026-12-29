type Root = { id: string; path: string };

export function folderLabel(folder: Root, folders: readonly Root[]) {
  const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);
  const segments = parts(folder.path);
  for (let depth = 1; depth <= segments.length; depth++) {
    const label = segments.slice(-depth).join('/');
    if (!folders.some(other => other.id !== folder.id &&
      parts(other.path).slice(-depth).join('/').toLowerCase() === label.toLowerCase())) {
      return label;
    }
  }
  return folder.path + ' · ' + folder.id;
}
