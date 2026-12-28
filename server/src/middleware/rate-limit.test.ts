import { describe, expect, it } from 'vitest';
import { createCollabAuthLimiter, createWsRateLimiter } from './rate-limit';

/**
 * The limiters whose windows a socket test cannot wait for. The bugs these
 * catch: a single burst (a reconnect, a large paste) closing a real client's
 * socket, a flood never closing one, and a user locked out for good.
 */
describe('createWsRateLimiter', () => {
  function flooding(limits: { maxMessages: number; maxBytes: number }, bytesPerMessage: number) {
    let time = 0;
    const limiter = createWsRateLimiter(() => time, limits);
    return (messages: number) => {
      let result = 'ok';
      for (let i = 0; i < messages; i++) result = limiter.consume(bytesPerMessage);
      time += 1000;
      return result;
    };
  }

  it('closes a socket only after three seconds in a row over the message limit', () => {
    const second = flooding({ maxMessages: 5, maxBytes: 1000 }, 1);
    expect([second(6), second(6), second(6), second(1)]).toEqual(['ok', 'ok', 'ok', 'terminate']);
  });

  it('counts bytes as well as messages', () => {
    const second = flooding({ maxMessages: 5, maxBytes: 1000 }, 1001);
    expect([second(1), second(1), second(1), second(1)]).toEqual(['ok', 'ok', 'ok', 'terminate']);
  });

  it('starts over after a second within the limits', () => {
    const second = flooding({ maxMessages: 5, maxBytes: 1000 }, 1);
    expect([second(6), second(6), second(5), second(6), second(6), second(1)]).not.toContain(
      'terminate'
    );
  });
});

describe('createCollabAuthLimiter', () => {
  it('refuses a user over the limit until the minute is up, and nobody else', () => {
    let time = 0;
    const mayAuthenticate = createCollabAuthLimiter(() => time);
    const first = Array.from({ length: 301 }, () => mayAuthenticate('ada'));
    expect(first.indexOf(false)).toBe(300);
    expect(mayAuthenticate('grace')).toBe(true);
    time = 60_000;
    expect(mayAuthenticate('ada')).toBe(true);
  });
});
