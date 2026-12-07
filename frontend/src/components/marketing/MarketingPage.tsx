import { getTranslations } from 'next-intl/server';
import { AppearanceMenu } from './AppearanceMenu';
import { LocaleMenu } from './LocaleMenu';
import { Signal } from './Signal';

const CONTACT_EMAIL = 'hello@greenwave.example';

const CYCLE_STEPS = ['green', 'yellow', 'allRed', 'decision'] as const;
const CYCLE_LAMP = { green: 'green', yellow: 'amber', allRed: 'red', decision: 'off' } as const;

const MODES = ['fixed', 'adaptive', 'ai', 'manual'] as const;
const SHAPES = ['cross', 'roundabout', 'y', 't', 'penta'] as const;
const WHY = ['wait', 'safety', 'control'] as const;

/**
 * Public marketing page. It deliberately contains no link into the operator
 * console: the console is a separate URL handed out of band.
 */
export async function MarketingPage() {
  const t = await getTranslations('marketing');
  const common = await getTranslations('common');

  return (
    <div className="min-h-screen bg-bg text-fg">
      <header className="sticky top-0 z-20 border-b border-hair bg-bg/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-8 px-6">
          <span className="text-[11.5px] font-medium tracking-[0.18em]">{common('appName')}</span>
          <nav className="hidden gap-6 text-[12.5px] text-muted md:flex">
            <a href="#cycle" className="transition-colors hover:text-fg">
              {t('cycle.title')}
            </a>
            <a href="#modes" className="transition-colors hover:text-fg">
              {t('modes.title')}
            </a>
            <a href="#field-notes" className="transition-colors hover:text-fg">
              {t('fieldNotes.title')}
            </a>
            <a href="#why" className="transition-colors hover:text-fg">
              {t('why.title')}
            </a>
            <a href="#contact" className="transition-colors hover:text-fg">
              {t('contact.title')}
            </a>
          </nav>
          <div className="ml-auto flex items-center gap-6">
            <LocaleMenu />
            <AppearanceMenu />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-6">
        {/* hero */}
        <section className="grid items-center gap-12 py-24 md:grid-cols-[1fr_auto] md:py-32">
          <div>
            <div className="lbl">{t('eyebrow')}</div>
            <h1 className="mt-6 text-[clamp(3rem,9vw,7.5rem)] font-light leading-[0.95] tracking-[-0.04em]">
              {t('headlineLine1')}
              <br />
              <span className="text-accent">{t('headlineLine2')}</span>
            </h1>
            <p className="mt-8 max-w-xl text-[15px] leading-relaxed text-muted">{t('body')}</p>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <a
                href="#contact"
                className="inline-flex h-10 items-center rounded-md bg-accent-solid px-5 text-[13px] font-medium text-accent-on transition-opacity hover:opacity-90"
              >
                {t('ctaPrimary')}
              </a>
              <a
                href="#cycle"
                className="inline-flex h-10 items-center rounded-md border border-hair2 px-5 text-[13px] transition-colors hover:border-faint"
              >
                {t('ctaSecondary')}
              </a>
            </div>
          </div>
          <div className="hidden md:block">
            <Signal lit="red" className="h-72" />
            <div className="mt-5 text-center">
              <div className="numeral text-[34px]">2.0</div>
              <div className="lbl mt-1">{t('signalCaption')}</div>
            </div>
          </div>
        </section>

        {/* stats */}
        <section className="grid gap-10 border-t border-hair py-16 md:grid-cols-3">
          {(['junctions', 'modes', 'shapes'] as const).map((key) => (
            <div key={key}>
              <div className="numeral text-[52px]">{t(`stats.${key}.value`)}</div>
              <div className="mt-2 text-[13px] text-muted">{t(`stats.${key}.label`)}</div>
            </div>
          ))}
        </section>

        {/* the cycle */}
        <section id="cycle" className="border-t border-hair py-24">
          <div className="max-w-xl">
            <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('cycle.title')}</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('cycle.lead')}</p>
          </div>
          <div className="mt-14 grid gap-10 md:grid-cols-4">
            {CYCLE_STEPS.map((step, i) => (
              <div key={step} className="border-t border-hair pt-6">
                <div className="flex items-center justify-between">
                  <span className="lbl">0{i + 1}</span>
                  <Signal lit={CYCLE_LAMP[step]} className="h-12" />
                </div>
                <h3 className="mt-6 text-[17px] font-normal">{t(`cycle.steps.${step}.name`)}</h3>
                <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
                  {t(`cycle.steps.${step}.body`)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* modes */}
        <section id="modes" className="border-t border-hair py-24">
          <div className="max-w-xl">
            <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('modes.title')}</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('modes.lead')}</p>
          </div>
          <div className="mt-14 grid gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-4">
            {MODES.map((mode) => (
              <div key={mode} className="border-t border-hair pt-6">
                <h3 className="text-[17px] font-normal">{t(`modes.${mode}.name`)}</h3>
                <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
                  {t(`modes.${mode}.body`)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* field notes */}
        <section id="field-notes" className="border-t border-hair py-24">
          <div className="max-w-xl">
            <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('fieldNotes.title')}</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('fieldNotes.lead')}</p>
          </div>
          <div className="mt-14 divide-y divide-hair border-t border-hair">
            {SHAPES.map((shape) => (
              <div key={shape} className="grid gap-4 py-7 md:grid-cols-[220px_1fr]">
                <h3 className="text-[17px] font-normal">{t(`fieldNotes.${shape}.name`)}</h3>
                <p className="max-w-2xl text-[13.5px] leading-relaxed text-muted">
                  {t(`fieldNotes.${shape}.body`)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* why it matters */}
        <section id="why" className="border-t border-hair py-24">
          <div className="max-w-xl">
            <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('why.title')}</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('why.lead')}</p>
          </div>
          <div className="mt-14 grid gap-10 md:grid-cols-3">
            {WHY.map((item) => (
              <div key={item} className="border-t border-hair pt-6">
                <h3 className="text-[17px] font-normal">{t(`why.items.${item}.name`)}</h3>
                <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
                  {t(`why.items.${item}.body`)}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* contact */}
        <section id="contact" className="border-t border-hair py-24">
          <div className="grid gap-10 md:grid-cols-[1fr_auto] md:items-end">
            <div className="max-w-xl">
              <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('contact.title')}</h2>
              <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('contact.lead')}</p>
            </div>
            <a
              href={`mailto:${CONTACT_EMAIL}`}
              className="inline-flex h-10 items-center rounded-md bg-accent-solid px-5 text-[13px] font-medium text-accent-on transition-opacity hover:opacity-90"
            >
              {CONTACT_EMAIL}
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-hair">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-6 py-10 text-[12px] text-faint md:flex-row md:items-center md:justify-between">
          <span>
            {common('appName')} — {t('footer.tagline')}
          </span>
          <span>{t('footer.rights')}</span>
        </div>
      </footer>
    </div>
  );
}
