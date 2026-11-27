export type TokenKind =
  | 'plain'
  | 'keyword'
  | 'string'
  | 'comment'
  | 'number'
  | 'function'
  | 'type'
  | 'property'
  | 'operator'
  | 'builtin';

export interface Token {
  text: string;
  kind: TokenKind;
}

type Family = 'js' | 'py' | 'shell' | 'json' | 'css' | 'html' | 'sql' | 'rust' | 'go' | 'generic';

const KEYWORDS: Record<Family, Set<string>> = {
  js: new Set(
    'const let var function return if else for while do switch case break continue new class extends super import export from default async await try catch finally throw typeof instanceof in of this null undefined true false void delete yield static get set interface type enum implements public private protected readonly declare namespace as satisfies keyof infer is'.split(
      ' ',
    ),
  ),
  py: new Set(
    'def class return if elif else for while break continue import from as try except finally raise with lambda yield async await pass global nonlocal assert del in is not and or None True False match case self'.split(
      ' ',
    ),
  ),
  shell: new Set(
    'if then else elif fi for while do done case esac function return exit export local readonly echo cd ls mkdir rm cp mv cat grep sed awk curl git npm npx node python pip param foreach in $true $false $null'.split(
      ' ',
    ),
  ),
  json: new Set(['true', 'false', 'null']),
  css: new Set(['important', 'media', 'import', 'from', 'keyframes', 'root']),
  html: new Set(['div', 'span', 'class', 'id', 'href', 'src', 'true', 'false']),
  sql: new Set(
    'select from where insert into values update set delete create table alter drop index join left right inner outer on group by order limit offset and or not null as distinct'.split(
      ' ',
    ),
  ),
  rust: new Set(
    'fn let mut pub use mod struct enum impl trait for while loop if else match return self Self const static async await move ref where unsafe crate super dyn'.split(
      ' ',
    ),
  ),
  go: new Set(
    'package import func var const type struct interface map chan go defer return if else for range switch case default break continue nil true false make new len cap'.split(
      ' ',
    ),
  ),
  generic: new Set(['true', 'false', 'null', 'nil', 'None', 'True', 'False']),
};

const BUILTINS = new Set([
  'console',
  'process',
  'require',
  'module',
  'exports',
  'window',
  'document',
  'Math',
  'JSON',
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'Promise',
  'Map',
  'Set',
  'Date',
  'Error',
  'print',
  'len',
  'range',
  'str',
  'int',
  'float',
  'list',
  'dict',
  'self',
  'this',
  'fmt',
  'String',
]);

export function languageFamily(language: string): Family {
  const lang = language.toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'javascript', 'typescript', 'mjs', 'cjs'].includes(lang)) return 'js';
  if (['py', 'python'].includes(lang)) return 'py';
  if (['sh', 'bash', 'zsh', 'shell', 'powershell', 'ps1', 'pwsh', 'cmd'].includes(lang)) return 'shell';
  if (lang === 'json' || lang === 'jsonc') return 'json';
  if (['css', 'scss', 'less'].includes(lang)) return 'css';
  if (['html', 'xml', 'svg', 'vue', 'svelte'].includes(lang)) return 'html';
  if (lang === 'sql') return 'sql';
  if (['rs', 'rust'].includes(lang)) return 'rust';
  if (lang === 'go') return 'go';
  return 'generic';
}

/** Lightweight syntax highlighting for the terminal. */
export function highlight(code: string, language: string): Token[][] {
  const family = languageFamily(language);
  const lines = code.split(/\r?\n/);
  const out: Token[][] = [];
  let blockComment = false;

  for (const line of lines) {
    const tokens: Token[] = [];
    let index = 0;
    let plain = '';

    const flush = (): void => {
      if (plain) {
        tokens.push({ text: plain, kind: 'plain' });
        plain = '';
      }
    };
    const push = (text: string, kind: TokenKind): void => {
      flush();
      tokens.push({ text, kind });
    };

    while (index < line.length) {
      const rest = line.slice(index);

      if (blockComment) {
        const end = rest.indexOf('*/');
        if (end === -1) {
          push(rest, 'comment');
          index = line.length;
        } else {
          push(rest.slice(0, end + 2), 'comment');
          index += end + 2;
          blockComment = false;
        }
        continue;
      }

      const isSlashComment = family === 'js' || family === 'rust' || family === 'go' || family === 'css';
      const isHashComment = family === 'py' || family === 'shell';
      const isSqlComment = family === 'sql';

      if ((isSlashComment && rest.startsWith('//')) || (isHashComment && rest.startsWith('#')) || (isSqlComment && rest.startsWith('--'))) {
        push(rest, 'comment');
        index = line.length;
        continue;
      }
      if (isSlashComment && rest.startsWith('/*')) {
        const end = rest.indexOf('*/', 2);
        if (end === -1) {
          push(rest, 'comment');
          blockComment = true;
          index = line.length;
        } else {
          push(rest.slice(0, end + 2), 'comment');
          index += end + 2;
        }
        continue;
      }
      if (family === 'html' && rest.startsWith('<!--')) {
        const end = rest.indexOf('-->', 4);
        if (end === -1) {
          push(rest, 'comment');
          index = line.length;
        } else {
          push(rest.slice(0, end + 3), 'comment');
          index += end + 3;
        }
        continue;
      }

      const char = line[index]!;
      if (char === '"' || char === "'" || char === '`') {
        const quote = char;
        let end = index + 1;
        while (end < line.length) {
          if (line[end] === '\\') {
            end += 2;
            continue;
          }
          if (line[end] === quote) {
            end += 1;
            break;
          }
          end += 1;
        }
        push(line.slice(index, Math.min(end, line.length)), 'string');
        index = end;
        continue;
      }

      if (char === '$' && index + 1 < line.length && /[A-Za-z_{(]/.test(line[index + 1]!)) {
        const match = /^\$[A-Za-z_][\w]*|^\$\{[^}]*\}/.exec(rest);
        if (match) {
          push(match[0], 'builtin');
          index += match[0].length;
          continue;
        }
      }

      if (/[0-9]/.test(char) && !/[\w$]/.test(line[index - 1] ?? '')) {
        const match = /^(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest);
        if (match) {
          push(match[0], 'number');
          index += match[0].length;
          continue;
        }
      }

      if (/[A-Za-z_$@]/.test(char)) {
        const match = /^[A-Za-z_$@][\w$]*/.exec(rest);
        if (match) {
          const word = match[0];
          const after = line.slice(index + word.length);
          const nextChar = after.match(/^\s*(.)/)?.[1];
          let kind: TokenKind = 'plain';
          if (KEYWORDS[family].has(word)) kind = 'keyword';
          else if (BUILTINS.has(word) && family !== 'json') kind = 'builtin';
          else if (nextChar === '(') kind = 'function';
          else if (family === 'json' && /^\s*:/.test(after)) kind = 'property';
          else if (/^[A-Z]/.test(word) && family !== 'shell') kind = 'type';
          else if (family === 'shell' && word.startsWith('$')) kind = 'builtin';
          push(word, kind);
          index += word.length;
          continue;
        }
      }

      if (char === '<' && family === 'html') {
        const match = /^<\/?[\w:-]+/.exec(rest);
        if (match) {
          push(match[0], 'keyword');
          index += match[0].length;
          continue;
        }
      }

      if (/^[=<>+\-*/%!&|?:^~.,;()[\]{}]$/.test(char)) {
        push(char, 'operator');
        index += 1;
        continue;
      }

      plain += char;
      index += 1;
    }
    flush();
    out.push(tokens);
  }

  return out;
}
