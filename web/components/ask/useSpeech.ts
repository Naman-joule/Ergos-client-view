'use client';
import { useEffect, useRef, useState } from 'react';

// Speech to text with the browser's own recognition (Web Speech API): Chrome, Edge and Safari; not Firefox.
// Nothing is sent to Ask Ergos until the user presses send. Note: Chrome and Edge do the recognition on
// Google's / Microsoft's servers; Safari may do it on the device.

interface Alternative { transcript: string }
interface Result { isFinal: boolean; 0: Alternative; length: number }
interface ResultEvent { resultIndex: number; results: { length: number; [i: number]: Result } }
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean;
  onresult: ((e: ResultEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
}
type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it in the browser’s site settings.',
  'service-not-allowed': 'Speech recognition is turned off in this browser.',
  'audio-capture': 'No microphone was found.',
  network: 'Speech recognition needs an internet connection.',
};

/**
 * `onText(text)` gets the full transcript so far (final + what is still being recognised), to show live in the
 * question box. Stops on its own after a pause, or with stop().
 */
export function useSpeech(onText: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recognition | null>(null);
  const cb = useRef(onText);
  cb.current = onText;

  useEffect(() => {
    setSupported(!!ctor());
    return () => rec.current?.abort();
  }, []);

  function start(lang = 'en-IN') {
    const C = ctor();
    if (!C || listening) return;
    const r = new C();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    let finalText = '';
    r.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText += res[0].transcript;
        else interim += res[0].transcript;
      }
      cb.current((finalText + interim).replace(/\s+/g, ' ').trim());
    };
    r.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') setError(ERRORS[e.error] ?? 'Speech recognition stopped.'); };
    r.onend = () => { setListening(false); rec.current = null; };
    rec.current = r;
    setError(null);
    try { r.start(); setListening(true); } catch { setError('Could not start the microphone.'); }
  }

  const stop = () => rec.current?.stop();
  return { supported, listening, error, start, stop };
}
