import { useEffect, useRef } from "react";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";

interface CodeEditorProps {
  value: string;
  onChange: (next: string) => void;
  ariaLabel: string;
}

const monochromeTheme = EditorView.theme(
  {
    "&": {
      backgroundColor: "#0d0d0f",
      color: "#f5f5f7",
      fontSize: "13px",
      fontFamily: "var(--font-mono)",
      borderRadius: "14px",
      border: "1px solid rgba(255,255,255,0.12)",
      minHeight: "220px",
    },
    ".cm-content": {
      padding: "14px 0",
      caretColor: "#f5f5f7",
    },
    ".cm-gutters": {
      backgroundColor: "#0d0d0f",
      color: "#6e6e73",
      borderRight: "1px solid rgba(255,255,255,0.08)",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255,255,255,0.04)",
    },
    "&.cm-focused": {
      outline: "2px solid #f5f5f7",
      outlineOffset: "2px",
    },
  },
  { dark: true },
);

export default function CodeEditor({ value, onChange, ariaLabel }: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!hostRef.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        javascript({ typescript: true }),
        monochromeTheme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [ariaLabel]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return <div ref={hostRef} className="w-full" />;
}
