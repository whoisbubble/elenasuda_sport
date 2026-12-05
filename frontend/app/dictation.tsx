"use client";

import { Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Recognition = {
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function appendDictation(value: string, text: string, limit: number) {
  return [value.trimEnd(), text.trim()].filter(Boolean).join(" ").slice(0, limit);
}

export function Dictation({ onText, disabled }: { onText: (text: string) => void; disabled?: boolean }) {
  const recognition = useRef<Recognition | null>(null);
  const [listening, setListening] = useState(false);
  const [help, setHelp] = useState("");

  useEffect(() => () => {
    const current = recognition.current;
    if (!current) return;
    current.onend = current.onerror = current.onresult = null;
    current.abort();
  }, []);

  useEffect(() => {
    if (disabled) recognition.current?.abort();
  }, [disabled]);

  function toggle() {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    const browser = window as SpeechWindow;
    const Recognizer = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    const fallback = "На iPhone можно нажать микрофон на клавиатуре и надиктовать текст в поле.";
    if (!Recognizer || !window.isSecureContext) {
      setHelp(fallback);
      return;
    }
    const current = new Recognizer();
    current.lang = "ru-RU";
    current.onresult = (event) => {
      const phrase = Array.from(event.results).slice(event.resultIndex).map((result) => result[0]?.transcript ?? "").join(" ").trim();
      if (phrase) onText(phrase);
    };
    current.onerror = (event) => {
      if (event.error !== "aborted") setHelp("Браузер не распознал речь. " + fallback);
    };
    current.onend = () => {
      recognition.current = null;
      setListening(false);
    };
    try {
      current.start();
      recognition.current = current;
      setListening(true);
      setHelp("");
    } catch {
      setHelp(fallback);
    }
  }

  return <div className="dictation">
    <button className="secondary" type="button" disabled={disabled} onClick={toggle} aria-pressed={listening}>
      {listening ? <Square size={16} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
      {listening ? "Остановить запись" : "Диктовать"}
    </button>
    {help && <p className="field-note" role="status">{help}</p>}
  </div>;
}
