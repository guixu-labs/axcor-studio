export function display(value: string) {
  const sensitive =
    /secret|passw(or)?d|token|credential|authorization|bearer|api[-_ ]?key|sk-|signature|access[-_ ]?key|private.key/i;
  return sensitive.test(value) || /https?:\/\/[^\s/]*@|[A-Za-z0-9_+-]{32}/i.test(value) ? '••••' : value;
}
