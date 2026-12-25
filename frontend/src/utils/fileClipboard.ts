export interface FileClipboard {
  paths: string[];
}

let clipboard: FileClipboard | null = null;

export function setFileClipboard(paths: string[]): void {
  clipboard = paths.length ? { paths: [...paths] } : null;
}

export function getFileClipboard(): FileClipboard | null {
  return clipboard ? { paths: [...clipboard.paths] } : null;
}
