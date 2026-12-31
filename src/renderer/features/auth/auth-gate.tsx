import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useDesktopCompatibility } from '@renderer/features/update-required/use-desktop-compatibility';
import { rpc } from '@renderer/lib/ipc';
import { Button } from '@renderer/lib/ui/button';
import { FOCUS_RING } from '@renderer/lib/ui/focus-ring';
import { log } from '@renderer/utils/logger';
import { cn } from '@renderer/utils/utils';
import { AuthFlowTrack } from './auth-flow-track';
import { AuthPreviewPanel } from './auth-preview-panel';
import { ChordWordmark } from './chord-wordmark';

/**
 * Boot phases, in order. The old sequence opened on an orange line expanding
 * across a CRT bezel; the wordmark rasters in instead, so the first thing on
 * screen is the product's name rather than a stray accent blip.
 */
type BootPhase = 'dark' | 'raster' | 'tagline' | 'flow' | 'reveal' | 'ready';

const SEQUENCE: [BootPhase, number][] = [
  ['raster', 420],
  ['tagline', 420],
  ['flow', 360],
  ['reveal', 620],
  ['ready', 260],
];

const AFTER: Record<Exclude<BootPhase, 'dark'>, BootPhase[]> = {
  raster: ['raster', 'tagline', 'flow', 'reveal', 'ready'],
  tagline: ['tagline', 'flow', 'reveal', 'ready'],
  flow: ['flow', 'reveal', 'ready'],
  reveal: ['reveal', 'ready'],
  ready: ['ready'],
};

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function useBootPhase(): BootPhase {
  // Someone who asked the OS for less motion gets the finished screen, not a
  // faster version of the animation — so they START at 'ready' rather than
  // being moved there by an effect.
  const [phase, setPhase] = useState<BootPhase>(() => (prefersReducedMotion() ? 'ready' : 'dark'));
  const hasBooted = useRef(false);

  useEffect(() => {
    if (hasBooted.current) return;
    hasBooted.current = true;
    if (prefersReducedMotion()) return;

    // Each step owns its timer, so unmounting mid-boot must clear all of them —
    // keeping only the last handle left earlier phases firing after unmount.
    const timers: ReturnType<typeof setTimeout>[] = [];
    let elapsed = 0;
    for (const [next, delay] of SEQUENCE) {
      elapsed += delay;
      timers.push(setTimeout(() => setPhase(next), elapsed));
    }
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);

  return phase;
}

/**
 * The legal links open in the user's browser. Their URLs come from
 * main-process config (`CHORD_TERMS_URL` / `CHORD_PRIVACY_URL`), so until that
 * read resolves the label renders as plain text rather than a link to nowhere.
 */
function LegalLink({ label, url }: { label: string; url: string | undefined }) {
  if (!url) {
    return <span className="text-text-passive">{label}</span>;
  }
  return (
    <button
      onClick={() => void rpc.app.openExternal(url)}
      className={cn(
        'cursor-pointer rounded border-none bg-transparent p-0 text-tiny tracking-tiny text-text-passive underline-offset-2 hover:text-text-muted hover:underline',
        FOCUS_RING
      )}
    >
      {label}
    </button>
  );
}

/** Sign in and Cancel take the focus from each other, so a held Enter would press both in turn. */
function ignoreHeldKey(e: KeyboardEvent) {
  if (e.repeat) e.preventDefault();
}

export function AuthGate({ onAuthenticated }: { onAuthenticated: () => void }) {
  const phase = useBootPhase();
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A launch that could not read the sync server still reaches sign-in (a
  // failed read never blocks); this says why sign-in may not work.
  const { data: compatibility } = useDesktopCompatibility();
  const serverUnreachable = compatibility?.state === 'unknown' && compatibility.checked;
  const { data: publicUrls } = useQuery({
    queryKey: ['app', 'publicUrls'],
    queryFn: () => rpc.app.getPublicUrls(),
    staleTime: Infinity,
  });

  const signInRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelHadFocus = useRef(false);
  const waitLineId = useId();
  const errorId = useId();

  // The control under the keyboard goes away at both ends of the wait: Sign in is disabled, then
  // Cancel is removed. Focus follows, except when the person has moved it elsewhere meanwhile.
  useEffect(() => {
    if (signingIn) {
      cancelRef.current?.focus();
    } else if (cancelHadFocus.current) {
      cancelHadFocus.current = false;
      signInRef.current?.focus();
    }
  }, [signingIn]);

  const handleSignIn = useCallback(async () => {
    setSigningIn(true);
    setError(null);
    try {
      const result = await rpc.account.signIn();
      if (result.success) {
        onAuthenticated();
      } else {
        setError(result.cancelled ? null : result.error);
      }
    } catch (e) {
      // Main answers every failed sign-in, so this is the call itself failing.
      log.error('[auth] the sign-in call failed', e);
      setError('Sign-in failed. Try again.');
    } finally {
      cancelHadFocus.current = document.activeElement === cancelRef.current;
      setSigningIn(false);
    }
  }, [onAuthenticated]);

  // The wait ends when `signIn` answers, never here: a sign-in already landing goes on.
  const handleCancel = async () => {
    try {
      await rpc.account.cancelSignIn();
    } catch (e) {
      log.error('[auth] the cancel call failed', e);
      // Cancel is gone when the wait has ended meanwhile, and then this is no longer news.
      if (cancelRef.current) setError('Chord could not cancel. Try again.');
    }
  };

  const shown = (after: Exclude<BootPhase, 'dark'>) => AFTER[after].includes(phase);
  const ready = phase === 'ready';
  const stage = 'transition-[opacity,transform] duration-[520ms] ease-[cubic-bezier(.33,1,.68,1)]';

  return (
    // The window's minimum is 700×500, where this content is taller than the
    // viewport. Scrolling (rather than `overflow-hidden`) keeps the wordmark
    // and the CTA reachable instead of cropping them off the top and bottom.
    <div className="relative h-screen select-none overflow-y-auto overflow-x-hidden bg-surface text-text">
      {/* Atmosphere. Fixed, not absolute, so the wash stays put if the content
          scrolls. The bloom reuses the brand-derived ambient glow token, so it
          can never drift to a different orange than the button. */}
      <div
        className={cn(
          'pointer-events-none fixed inset-0 z-[1] transition-opacity duration-[900ms]',
          phase === 'dark' ? 'opacity-0' : 'opacity-100'
        )}
        style={{
          background:
            'radial-gradient(ellipse 66% 48% at 50% 30%, var(--surface-hover) 0%, transparent 76%)',
        }}
      />
      <div
        className={cn(
          'pointer-events-none fixed inset-0 z-[3] transition-opacity duration-[600ms]',
          phase === 'dark' ? 'opacity-0' : 'opacity-50'
        )}
        style={{
          backgroundImage:
            'repeating-linear-gradient(0deg, transparent, transparent 2px, var(--crt-scanline) 2px, var(--crt-scanline) 4px)',
          animation: phase === 'dark' ? 'none' : 'scanline-drift 8s linear infinite',
        }}
      />

      {/* min-h-full + my-auto rather than `items-center` on the scroll
          container: centring a flex child that overflows makes its top
          unreachable in Chromium. */}
      <div className="relative z-[4] flex min-h-full items-center justify-center px-16 py-10">
        <div className="w-full max-w-[1180px]">
          {/* The raster is drawn at a fixed cell size, so it shrinks by transform
            inside a box whose height tracks the scale. */}
          <div className="mb-[18px] flex h-[54px] items-center justify-center xl:h-[75px]">
            <div className="origin-center scale-[.72] xl:scale-100">
              <ChordWordmark lit={phase !== 'dark'} />
            </div>
          </div>

          <p
            className={cn(
              'mb-8 text-center text-body tracking-body text-text-passive xl:mb-[52px]',
              stage,
              shown('tagline') ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
            )}
          >
            Where teams align before agents build
          </p>

          <div className="flex items-start justify-center gap-[52px] xl:justify-start">
            <div className="w-[472px] max-w-full shrink-0 pt-1.5">
              <p
                className={cn(
                  'mb-1.5 text-body tracking-body font-semibold text-text',
                  stage,
                  shown('tagline') ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
                )}
              >
                Align, then build. Every cycle.
              </p>
              <p
                style={{ transitionDelay: '60ms' }}
                className={cn(
                  'mb-[86px] text-tiny tracking-tiny text-text-passive xl:mb-[92px]',
                  stage,
                  shown('tagline') ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
                )}
              >
                Your issues and your team shape one shared plan. Agents only build what everyone
                agreed to.
              </p>

              <AuthFlowTrack drawn={shown('flow')} sourcesShown={shown('reveal')} />

              <div className="mt-12 flex items-center gap-2 xl:mt-[74px]">
                <button
                  ref={signInRef}
                  onClick={handleSignIn}
                  onKeyDown={ignoreHeldKey}
                  disabled={!ready || signingIn}
                  // The alert may come while the person is in the browser; focus is here on return.
                  aria-describedby={error ? errorId : undefined}
                  className={cn(
                    'inline-flex h-11 items-center gap-2 rounded-lg px-6 text-body tracking-body font-semibold',
                    'bg-action-bg text-action-fg',
                    stage,
                    FOCUS_RING,
                    ready
                      ? 'translate-y-0 opacity-100'
                      : 'pointer-events-none translate-y-2 opacity-0',
                    ready && !signingIn && 'hover:bg-action-bg-hover hover:-translate-y-px',
                    signingIn && 'cursor-wait opacity-70'
                  )}
                >
                  {signingIn ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                      Waiting for your browser…
                    </>
                  ) : (
                    'Sign in'
                  )}
                </button>
                {signingIn && (
                  <Button
                    ref={cancelRef}
                    variant="ghost"
                    onClick={() => void handleCancel()}
                    onKeyDown={ignoreHeldKey}
                    aria-describedby={error ? undefined : waitLineId}
                  >
                    Cancel
                  </Button>
                )}
              </div>

              {/* One message at a time: the error, else the wait, else the sync-server note. */}
              {error && (
                <p
                  id={errorId}
                  role="alert"
                  className="mt-4 max-w-[320px] text-tiny tracking-tiny text-status-err"
                >
                  {error}
                </p>
              )}
              {signingIn && !error && (
                // Read out as Cancel's description when the focus lands there: a live region
                // would compete with that move and could go unheard.
                <p
                  id={waitLineId}
                  className="mt-4 max-w-[320px] text-tiny tracking-tiny text-text-muted"
                >
                  Finish in your browser, then come back here.
                </p>
              )}
              {serverUnreachable && !error && !signingIn && (
                // It belongs with the Sign in button, so it enters when the button does.
                <p
                  role="status"
                  className={cn(
                    'mt-4 max-w-[320px] text-tiny tracking-tiny text-status-warn',
                    stage,
                    ready ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
                  )}
                >
                  Could not reach the Chord sync server. Sign-in and cloud features may not work
                  until it answers.
                </p>
              )}

              <p
                style={{ transitionDelay: '80ms' }}
                className={cn(
                  'mt-3 text-micro tracking-micro text-text-passive',
                  stage,
                  ready ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
                )}
              >
                By signing in, you agree to our <LegalLink label="Terms" url={publicUrls?.terms} />{' '}
                & <LegalLink label="Privacy" url={publicUrls?.privacy} />
              </p>
            </div>

            <AuthPreviewPanel shown={shown('reveal')} cursorLit={shown('reveal')} />
          </div>
        </div>
      </div>
    </div>
  );
}
