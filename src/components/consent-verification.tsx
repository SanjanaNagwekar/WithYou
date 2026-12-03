'use client';

import { useEffect, useState } from 'react';
import { BadgeCheck, RefreshCw } from 'lucide-react';
import { AudioSource, type AudioSourceMode } from '@/components/audio-source';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

type Challenge = { challengeId: string; phrase: string; expiresAt: string };
type VerifyResult = { passed: boolean; reasons: string[]; error?: string };

const reasonCopy: Record<string, string> = {
  transcript_mismatch: 'The words didn’t match the phrase. Read it exactly as shown, including the four words at the end.',
  speaker_mismatch: 'The voice didn’t match this profile’s voice sample. The person whose voice this is needs to record the phrase.',
  too_short: 'The recording was too short. Record the whole phrase at a natural pace.',
  no_speech: 'We couldn’t hear speech. Check the microphone and record in a quiet room.',
};

type Props = {
  voice: { id: string; name: string } | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVerified: (message: string) => Promise<void> | void;
};

/** Spoken-consent upgrade (ADR 0003): the speaker reads a fresh, single-use phrase. */
export function ConsentVerification({ voice, open, onOpenChange, onVerified }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="voice-dialog consent-dialog">
        {/* Mounted only while open, so every opening starts with fresh state and a fresh phrase. */}
        {open && voice && <ConsentForm key={voice.id} voice={voice} onOpenChange={onOpenChange} onVerified={onVerified} />}
      </DialogContent>
    </Dialog>
  );
}

function ConsentForm({
  voice,
  onOpenChange,
  onVerified,
}: {
  voice: { id: string; name: string };
  onOpenChange: (open: boolean) => void;
  onVerified: Props['onVerified'];
}) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [mode, setMode] = useState<AudioSourceMode>('record');
  const [recorded, setRecorded] = useState<File | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [failures, setFailures] = useState<string[]>([]);

  async function fetchPhrase(): Promise<{ challenge: Challenge | null; error: string }> {
    try {
      const response = await fetch(`/api/voices/${voice.id}/consent/challenge`, { method: 'POST' });
      const body = (await response.json()) as Challenge & { error?: string };
      if (!response.ok) return { challenge: null, error: body.error || 'A consent phrase could not be created.' };
      return { challenge: body, error: '' };
    } catch {
      return { challenge: null, error: 'A consent phrase could not be created.' };
    }
  }

  function applyPhrase(result: { challenge: Challenge | null; error: string }) {
    setChallenge(result.challenge);
    setError(result.error);
    setRecorded(null);
    setBusy(false);
  }

  async function requestPhrase() {
    setBusy(true);
    applyPhrase(await fetchPhrase());
  }

  useEffect(() => {
    // State is set only after the request resolves (busy starts true).
    void fetchPhrase().then(applyPhrase);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one phrase per mount
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError('');
    try {
      const form = new FormData(event.currentTarget);
      if (mode === 'record') {
        if (!recorded) throw new Error('Record the phrase before checking.');
        form.set('audio', recorded);
      }
      form.set('challengeId', challenge.challengeId);
      const response = await fetch(`/api/voices/${voice.id}/consent/verify`, { method: 'POST', body: form });
      const body = (await response.json()) as VerifyResult;
      if (!response.ok) throw new Error(body.error || 'Consent could not be checked.');
      if (body.passed) {
        onOpenChange(false);
        await onVerified(`Consent verified. ${voice.name}’s profile now shows a verified-consent badge.`);
        return;
      }
      setFailures(body.reasons);
      // Each phrase is single-use, so a retry needs a new one.
      await requestPhrase();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Consent could not be checked.');
      setChallenge(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
        <DialogHeader>
          <DialogTitle>Verify consent with {voice.name}</DialogTitle>
          <DialogDescription>
            If {voice.name} is with you, they can record the phrase below. We check that the words match and that
            the voice matches this profile’s sample. Verified voices get a badge and a higher daily limit.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          {challenge ? (
            <blockquote className="consent-phrase" aria-label="Consent phrase to read aloud">
              {challenge.phrase}
              <small>Single use · expires at {new Date(challenge.expiresAt).toLocaleTimeString()}</small>
            </blockquote>
          ) : (
            <p className="setup-note">{busy ? 'Preparing a phrase…' : 'No phrase is active.'}</p>
          )}
          {failures.length > 0 && (
            <div className="form-error" role="alert">
              <strong>Not verified yet.</strong>
              <ul>{failures.map((reason) => <li key={reason}>{reasonCopy[reason] ?? 'The recording could not be verified.'}</li>)}</ul>
              We made a new phrase for your next try.
            </div>
          )}
          <AudioSource
            idPrefix="consent"
            mode={mode}
            onModeChange={setMode}
            recordedFile={recorded}
            onRecordedFileChange={setRecorded}
            uploadLabel="Choose a recording of the phrase"
            disabled={busy || !challenge}
          />
          <p className="setup-note">
            The consent recording is kept privately as evidence and deleted with this profile. Recordings that fail are not kept.
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="consent-actions">
            <button type="button" className="secondary" onClick={() => void requestPhrase()} disabled={busy}>
              <RefreshCw size={14} /> New phrase
            </button>
            <button className="primary" disabled={busy || !challenge || (mode === 'record' && !recorded)}>
              <BadgeCheck size={15} /> {busy ? 'Checking…' : 'Check consent'}
            </button>
          </div>
        </form>
    </>
  );
}
