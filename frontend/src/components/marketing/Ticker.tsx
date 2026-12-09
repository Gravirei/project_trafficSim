import { Fragment } from 'react';
import { getTranslations } from 'next-intl/server';

/**
 * The mint strip across the top of the numbers section. The list is written
 * twice so `translateX(-50%)` loops without a seam; the whole strip is hidden
 * from assistive technology because it is decoration, not content.
 */
export async function Ticker() {
  const t = await getTranslations('marketing.numbers');
  const terms = t.raw('ticker') as string[];

  return (
    <div className="ticker" aria-hidden="true">
      <div className="tk-in">
        {[...terms, ...terms].map((term, i) => (
          <Fragment key={i}>
            <span>{term}</span>
            <i />
          </Fragment>
        ))}
      </div>
    </div>
  );
}
