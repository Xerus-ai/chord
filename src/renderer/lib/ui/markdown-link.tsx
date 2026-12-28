import React from 'react';
import { toast } from '@renderer/lib/hooks/use-toast';
import { rpc } from '@renderer/lib/ipc';
import { cn } from '@renderer/utils/utils';

async function openInBrowser(url: string): Promise<void> {
  const result = await rpc.app.openExternal(url);
  if (!result.success) throw new Error(result.error);
}

/**
 * A link in rendered markdown. A web address opens in the default browser,
 * whichever button is pressed; any other address has nowhere to open, so its
 * text renders as text. No `target`: the app window never opens another.
 */
export function MarkdownLink({
  href,
  className,
  children,
}: {
  href?: string;
  className?: string;
  children?: React.ReactNode;
}) {
  if (!href || !/^https?:\/\//i.test(href)) return <>{children}</>;

  const open = (e: React.MouseEvent) => {
    e.preventDefault();
    openInBrowser(href).catch((error: unknown) => {
      toast({
        title: "Couldn't open the link",
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive',
      });
    });
  };
  return (
    <a
      href={href}
      className={cn('text-text underline', className)}
      onClick={open}
      // Button 1 is the middle one; the right button opens nothing.
      onAuxClick={(e) => e.button === 1 && open(e)}
    >
      {children}
    </a>
  );
}
