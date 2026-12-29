import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Posts a composer's comment, one at a time. `post` answers true when the
 * comment is stored and the composer that sent it is still on screen: only
 * then may the composer clear or close itself. A comment that failed stays in
 * the composer (its sender has reported why), and one stored after its
 * composer was closed does not touch a composer opened since.
 */
export function useCommentPost() {
  const [posting, setPosting] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const post = useCallback(async (send: () => Promise<boolean>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPosting(true);
    try {
      const stored = await send();
      return stored && mounted.current;
    } finally {
      inFlight.current = false;
      setPosting(false);
    }
  }, []);

  return { posting, post };
}
