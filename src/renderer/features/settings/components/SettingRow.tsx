import React, { useId } from 'react';

/** Ties a control to the row it sits in; spread it on the row's switch or select. */
interface SettingRowLabelling {
  'aria-labelledby': string;
  'aria-describedby': string | undefined;
}

interface SettingRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title: React.ReactNode;
  description?: React.ReactNode;
  /**
   * A switch or a select has no name of its own: pass a function and spread what it is given on
   * the control, so a screen reader calls it by the row's title.
   */
  control: React.ReactNode | ((labelling: SettingRowLabelling) => React.ReactNode);
}

/**
 * One setting inside a section band: label and description on the left,
 * control on the right. Rows carry their own vertical padding and the band
 * draws a hairline between siblings (`SettingsPage`), so a card is a plain
 * column of rows with no gap of its own.
 */
export function SettingRow({ title, description, control, ...rest }: SettingRowProps) {
  const id = useId();
  const titleId = `${id}title`;
  const descriptionId = `${id}description`;
  return (
    <div
      {...rest}
      data-setting-row=""
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 py-3.5 [&+[data-setting-row]]:border-t [&+[data-setting-row]]:border-border-subtle"
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <div id={titleId} className="break-words text-body tracking-body text-text">
          {title}
        </div>
        {description && (
          <div id={descriptionId} className="break-words text-tiny tracking-tiny text-text-passive">
            {description}
          </div>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {typeof control === 'function'
          ? control({
              'aria-labelledby': titleId,
              'aria-describedby': description ? descriptionId : undefined,
            })
          : control}
      </div>
    </div>
  );
}
