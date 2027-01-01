import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Posts a composer's comment, one at a time. `post` answers true when the
 * comment is stored and the composer that sent it is still on screen: only
 * then may the composer clear or close itself. A comment that failed stays in
 * the composer (its sender has reported why), and one stored after its
 * composer was closed does not touch a composer opened since.
 *
 * Posting disables the button it was sent from, which drops the focus to the
 * page: it goes back to `field` once the post is answered, unless the user
 * has clicked somewhere else since.
 */
export function useCommentPost(field: RefObject<HTMLTextAreaElement | null>) {
  const [posting, setPosting] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const post = async (send: () => Promise<boolean>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPosting(true);
    let clickedElsewhere = false;
    const noteClick = () => {
      clickedElsewhere = true;
    };
    document.addEventListener('pointerdown', noteClick, true);
    try {
      const stored = await send();
      return stored && mounted.current;
    } finally {
      inFlight.current = false;
      setPosting(false);
      document.removeEventListener('pointerdown', noteClick, true);
      if (!clickedElsewhere && document.activeElement === document.body) {
        field.current?.focus({ preventScroll: true });
      }
    }
  };

  return { posting, post };
}
