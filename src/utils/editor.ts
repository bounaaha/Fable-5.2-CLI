import { spawn } from 'node:child_process';

/** Opens a file in the user's editor without blocking FABLE. */
export async function openInEditor(file: string): Promise<string> {
  const editor = process.env.VISUAL || process.env.EDITOR;
  const command =
    process.platform === 'win32'
      ? editor || 'notepad.exe'
      : editor || 'nano';
  return new Promise((resolve) => {
    try {
      const child = spawn(command, [file], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        shell: process.platform === 'win32' && Boolean(editor),
      });
      child.on('error', (error) => resolve(`Could not open editor (${error.message}). Edit the file directly: ${file}`));
      child.unref();
      setTimeout(() => resolve(`Opened ${file} in ${command}. Run /memory reload when you are done.`), 350);
    } catch (error) {
      resolve(`Could not open editor: ${error instanceof Error ? error.message : String(error)}. Edit the file directly: ${file}`);
    }
  });
}
