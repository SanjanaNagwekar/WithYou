'use client';

import { useState } from 'react';
import { ShieldCheck, ShieldQuestion } from 'lucide-react';

type Result = { withyou: boolean; watermarkDetected: boolean; probability: number; model: string };

export function ProvenanceChecker() {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Result | null>(null);

  async function check(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const form = new FormData();
      form.set('audio', file);
      const response = await fetch('/api/provenance/detect', { method: 'POST', body: form });
      const body = (await response.json()) as Result & { error?: string };
      if (!response.ok) throw new Error(body.error || 'The clip could not be checked.');
      setResult(body);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The clip could not be checked.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="provenance-checker" onSubmit={check} aria-label="Check a clip for a WithYou watermark">
      <label className="provenance-file">
        <span>Audio clip (MP3, WAV, M4A, AAC, OGG or WebM, under 15 MB)</span>
        <input
          type="file"
          name="audio"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.webm"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setResult(null);
            setError('');
          }}
        />
      </label>
      <button className="primary" type="submit" disabled={!file || busy}>
        {busy ? 'Checking…' : 'Check this clip'}
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && (
        <div className={`provenance-result ${result.withyou ? 'is-marked' : 'is-clear'}`} role="status">
          {result.withyou ? <ShieldCheck size={22} /> : <ShieldQuestion size={22} />}
          <div>
            <strong>
              {result.withyou
                ? 'This clip carries a WithYou watermark. It was generated with AI voice cloning.'
                : result.watermarkDetected
                  ? 'This clip carries an AudioSeal watermark, but not WithYou’s.'
                  : 'No WithYou watermark was found.'}
            </strong>
            <p>
              Detector confidence {Math.round(result.probability * 100)}% · {result.model}.{' '}
              {!result.withyou &&
                'This does not prove the clip is real: heavy editing, other tools, or recordings of a speaker can carry no mark.'}
            </p>
          </div>
        </div>
      )}
    </form>
  );
}
