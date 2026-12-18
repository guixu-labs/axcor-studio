const languages = {
  yaml: 'YAML',
  markdown: 'Markdown',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  json: 'JSON',
  python: 'Python',
  css: 'CSS',
  html: 'HTML',
  shell: 'Shell',
  ini: 'INI',
  xml: 'XML',
  cpp: 'C++',
  c: 'C',
  plaintext: 'Plain Text',
};

const byExtension = new Map<string, keyof typeof languages>([
  ['yaml', 'yaml'],
  ['yml', 'yaml'],
  ['md', 'markdown'],
  ['markdown', 'markdown'],
  ['ts', 'typescript'],
  ['tsx', 'typescript'],
  ['js', 'javascript'],
  ['jsx', 'javascript'],
  ['json', 'json'],
  ['py', 'python'],
  ['css', 'css'],
  ['html', 'html'],
  ['sh', 'shell'],
  ['toml', 'ini'],
  ['ini', 'ini'],
  ['xml', 'xml'],
  ['cpp', 'cpp'],
  ['cc', 'cpp'],
  ['hpp', 'cpp'],
  ['h', 'cpp'],
  ['c', 'c'],
]);

export function editorLanguage(path: string) {
  const extension = path.match(/\.([^./\\]+)$/)?.[1].toLowerCase();
  const id = byExtension.get(extension ?? '') ?? 'plaintext';
  return { id, label: extension === 'toml' ? 'TOML' : languages[id] };
}
