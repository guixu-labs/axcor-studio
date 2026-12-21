import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CaretRight, Columns, FloppyDisk, Play, Rows } from '@phosphor-icons/react';
import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import { editorLanguage } from './editorLanguage';
import './editorToolbar.css';

(self as { MonacoEnvironment?: monaco.Environment }).MonacoEnvironment = {
  getWorker: (_, language) => {
    if (language === 'typescript' || language === 'javascript') return new tsWorker();
    if (language === 'json') return new jsonWorker();
    if (language === 'css') return new cssWorker();
    if (language === 'html') return new htmlWorker();
    return new editorWorker();
  },
};

export type ApplyDraft = (file: string, before: string, after: string) => boolean;
interface EditorPanesProps {
  applyDraft: React.MutableRefObject<ApplyDraft | undefined>;
  activeFile: string;
  openFiles: string[];
  contents: Record<string, string>;
  onChange: (path: string, content: string) => void;
  onActivate: (path: string) => void;
  onConfigure: (path: string) => void;
  onSave: (path: string) => void;
  isDirty: (path: string) => boolean;
  splitDirection: 'none' | 'horizontal' | 'vertical';
  onSplit: (direction: 'none' | 'horizontal' | 'vertical') => void;
  readOnly: boolean;
  colorScheme: 'light' | 'dark';
  tokens: Record<string, string>;
  fontFamily: string;
  fontSize: number;
  messages: { splitVertical: string; splitHorizontal: string; save: string; runConfig: string };
}

export function EditorPanes(props: EditorPanesProps): JSX.Element {
  const { activeFile, openFiles, splitDirection, onActivate } = props;
  const [side, setSide] = useState(0);
  const [other, setOther] = useState(activeFile);
  const split = splitDirection !== 'none';
  const inactive = openFiles.includes(other) ? other : activeFile;
  useEffect(() => {
    if (!split) setSide(0);
    if (!split || !openFiles.includes(other)) setOther(activeFile);
  }, [split, activeFile, openFiles, other]);

  return (
    <div className={'editor-groups split-' + splitDirection}>
      {(split ? [0, 1] : [0]).map(index => {
        const active = !split || index === side;
        const file = active ? activeFile : inactive;
        return (
          <MonacoEditor
            key={index}
            {...props}
            activeFile={file}
            active={active}
            showSplitActions={index === 0}
            onFocus={() => {
              if (active) return;
              setOther(activeFile);
              setSide(index);
              onActivate(file);
            }}
          />
        );
      })}
    </div>
  );
}

function defineWorkbenchTheme(tokens: Record<string, string>, colorScheme: 'light' | 'dark'): void {
  monaco.editor.defineTheme('workbench', {
    base: colorScheme === 'dark' ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': tokens['surface-0'],
      'editor.foreground': tokens['text'],
      'editor.lineHighlightBackground': colorScheme === 'dark' ? '#ffffff08' : '#00000008',
      'editor.selectionBackground': tokens['accent-soft'],
      'editorCursor.foreground': tokens['accent'],
      'editorLineNumber.foreground': tokens['muted'],
      'editorLineNumber.activeForeground': tokens['text'],
      'editorGutter.background': tokens['surface-0'],
      'editorIndentGuide.background1': tokens['border'],
      'editorWidget.background': tokens['surface-1'],
      'editorWidget.border': tokens['border'],
      'editorSuggestWidget.background': tokens['surface-1'],
      'editorSuggestWidget.border': tokens['border'],
      'editorSuggestWidget.selectedBackground': tokens['accent-soft'],
      'scrollbarSlider.background': colorScheme === 'dark' ? '#ffffff22' : '#00000022',
      'scrollbarSlider.hoverBackground': colorScheme === 'dark' ? '#ffffff33' : '#00000033',
      focusBorder: tokens['accent'],
      'minimap.background': tokens['surface-0'],
    },
  });
  monaco.editor.setTheme('workbench');
}

function MonacoEditor({
  applyDraft,
  activeFile,
  active,
  contents,
  onChange,
  onSave,
  isDirty,
  onConfigure,
  onFocus,
  splitDirection,
  onSplit,
  showSplitActions,
  readOnly,
  colorScheme,
  tokens,
  fontFamily,
  fontSize,
  messages,
}: EditorPanesProps & { active: boolean; showSplitActions: boolean; onFocus: () => void }): JSX.Element {
  const content = contents[activeFile] ?? '';
  const language = editorLanguage(activeFile);
  const lastSlash = activeFile.lastIndexOf('/');
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>();
  const changeContent = useRef((value: string) => onChange(activeFile, value));

  useLayoutEffect(() => {
    changeContent.current = value => onChange(activeFile, value);
  }, [activeFile, onChange]);

  useLayoutEffect(() => {
    if (!host.current) return;
    editor.current = monaco.editor.create(host.current, {
      automaticLayout: true,
      lineHeight: 1.75,
      wordWrap: 'on',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'line',
    });
    editor.current.onDidChangeModelContent(event => {
      if (!event.isFlush) changeContent.current(editor.current?.getValue() ?? '');
    });
    return () => {
      editor.current?.dispose();
      editor.current = undefined;
    };
  }, []);

  useLayoutEffect(() => {
    if (!editor.current || editor.current.getValue() === content) return;
    editor.current.setValue(content);
  }, [content]);

  useLayoutEffect(() => {
    if (!active || readOnly) return;
    applyDraft.current = (file, before, after) => {
      const view = editor.current;
      const model = view?.getModel();
      if (!view || !model || file !== activeFile || model.getValue() !== before) return false;
      view.pushUndoStop();
      const changed = view.executeEdits('agent-patch', [{ range: model.getFullModelRange(), text: after }]);
      view.pushUndoStop();
      return changed;
    };
    return () => {
      applyDraft.current = undefined;
    };
  }, [active, activeFile, applyDraft, readOnly]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model) return;
    monaco.editor.setModelLanguage(model, language.id);
  }, [language.id]);

  useEffect(() => {
    if (!editor.current) return;
    defineWorkbenchTheme(tokens, colorScheme);
  }, [colorScheme, tokens]);

  useEffect(() => {
    editor.current?.updateOptions({ fontFamily, fontSize, readOnly });
  }, [fontFamily, fontSize, readOnly]);

  return (
    <section className="editor-pane" data-active={active} onFocusCapture={onFocus} onPointerDownCapture={onFocus}>
      <div className="editor-toolbar">
        <h2 title={activeFile} aria-label={activeFile}>
          {lastSlash !== -1 && (
            <>
              <span>{activeFile.slice(0, lastSlash)}</span>
              <CaretRight size={11} aria-hidden />
            </>
          )}
          <span>{activeFile.slice(lastSlash + 1)}</span>
        </h2>
        <div className="editor-actions">
          {showSplitActions && (
            <>
              <button
                className="icon-button"
                type="button"
                title={messages.splitVertical}
                aria-label={messages.splitVertical}
                onClick={() => onSplit(splitDirection === 'vertical' ? 'none' : 'vertical')}
              >
                <Columns size={16} aria-hidden />
              </button>
              <button
                className="icon-button"
                type="button"
                title={messages.splitHorizontal}
                aria-label={messages.splitHorizontal}
                onClick={() => onSplit(splitDirection === 'horizontal' ? 'none' : 'horizontal')}
              >
                <Rows size={16} aria-hidden />
              </button>
            </>
          )}
          <button
            type="button"
            className="secondary-button"
            title={messages.save}
            aria-label={messages.save + ' · ' + activeFile}
            disabled={readOnly || !isDirty(activeFile)}
            onClick={() => onSave(activeFile)}
          >
            <FloppyDisk size={15} aria-hidden />
            <span>{messages.save}</span>
          </button>
          {language.id === 'yaml' && (
            <button
              className="editor-run"
              type="button"
              title={messages.runConfig}
              aria-label={messages.runConfig + ' · ' + activeFile}
              disabled={readOnly}
              onClick={() => onConfigure(activeFile)}
            >
              <Play size={15} weight="fill" aria-hidden />
              <span>{messages.runConfig}</span>
            </button>
          )}
        </div>
      </div>
      <div className="monaco-host" ref={host} />
    </section>
  );
}
