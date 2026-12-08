import { getTranslations } from 'next-intl/server';
import { AppearanceMenu } from './AppearanceMenu';
import { CountUp } from './CountUp';
import { LiveJunction } from './LiveJunction';
import { LocaleMenu } from './LocaleMenu';
import { Marquee } from './Marquee';
import { Reveal } from './Reveal';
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
            {(
              [
                ['#cycle', t('cycle.title')],
                ['#modes', t('modes.title')],
                ['#field-notes', t('fieldNotes.title')],
                ['#why', t('why.title')],
                ['#contact', t('contact.title')],
              ] as const
            ).map(([href, label]) => (
              <a key={href} href={href} className="transition-colors duration-200 hover:text-fg">
                {label}
              </a>
            ))}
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
            <Reveal from="none">
              <div className="lbl">{t('eyebrow')}</div>
            </Reveal>
            <Reveal delay={0.08}>
              <h1 className="mt-6 text-[clamp(3rem,9vw,7.5rem)] font-light leading-[0.95] tracking-[-0.04em]">
                {t('headlineLine1')}
                <br />
                <span className="text-accent">{t('headlineLine2')}</span>
              </h1>
            </Reveal>
            <Reveal delay={0.16}>
              <p className="mt-8 max-w-xl text-[15px] leading-relaxed text-muted">{t('body')}</p>
            </Reveal>
            <Reveal delay={0.24}>
              <div className="mt-10 flex flex-wrap items-center gap-3">
                <a
                  href="#contact"
                  className="inline-flex h-10 items-center rounded-md bg-accent-solid px-5 text-[13px] font-medium text-accent-on transition-all duration-200 hover:opacity-90 hover:translate-y-[-1px]"
                >
                  {t('ctaPrimary')}
                </a>
                <a
                  href="#cycle"
                  className="inline-flex h-10 items-center rounded-md border border-hair2 px-5 text-[13px] transition-all duration-200 hover:border-faint hover:translate-y-[-1px]"
                >
                  {t('ctaSecondary')}
                </a>
              </div>
            </Reveal>
          </div>

          <Reveal delay={0.2} from="right" className="hidden md:block">
            <LiveJunction className="w-[300px]" />
          </Reveal>
        </section>

        {/* stats */}
        <section className="grid gap-10 border-t border-hair py-16 md:grid-cols-3">
          {(['junctions', 'modes', 'shapes'] as const).map((key, i) => (
            <Reveal key={key} delay={i * 0.08}>
              <div className="numeral text-[52px]">
                <CountUp value={Number(t(`stats.${key}.value`))} />
              </div>
              <div className="mt-2 text-[13px] text-muted">{t(`stats.${key}.label`)}</div>
            </Reveal>
          ))}
        </section>

        {/* junction shapes ticker */}
        <section className="border-t border-hair py-10">
          <Marquee className="text-muted" duration={46}>
            {SHAPES.map((shape) => (
              <span key={shape} className="flex shrink-0 items-center gap-12">
                <span className="text-[13px] tracking-[0.14em] uppercase">
                  {t(`fieldNotes.${shape}.name`)}
                </span>
                <span className="dot bg-hair2" />
              </span>
            ))}
          </Marquee>
        </section>

        {/* the cycle */}
        <section id="cycle" className="border-t border-hair py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('cycle.title')}</h2>
              <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('cycle.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-10 md:grid-cols-4">
            {CYCLE_STEPS.map((step, i) => (
              <Reveal key={step} delay={i * 0.1}>
                <div className="border-t border-hair pt-6">
                  <div className="flex items-center justify-between">
                    <span className="lbl">0{i + 1}</span>
                    <Signal lit={CYCLE_LAMP[step]} className="h-12" />
                  </div>
                  <h3 className="mt-6 text-[17px] font-normal">{t(`cycle.steps.${step}.name`)}</h3>
                  <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
                    {t(`cycle.steps.${step}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* modes */}
        <section id="modes" className="border-t border-hair py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('modes.title')}</h2>
              <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('modes.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-4">
            {MODES.map((mode, i) => (
              <Reveal key={mode} delay={i * 0.08}>
                <div className="group border-t border-hair pt-6 transition-colors duration-300 hover:border-accent">
                  <h3 className="text-[17px] font-normal transition-colors duration-300 group-hover:text-accent">
                    {t(`modes.${mode}.name`)}
                  </h3>
                  <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
                    {t(`modes.${mode}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* field notes */}
        <section id="field-notes" className="border-t border-hair py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('fieldNotes.title')}</h2>
              <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('fieldNotes.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 divide-y divide-hair border-t border-hair">
            {SHAPES.map((shape, i) => (
              <Reveal key={shape} delay={i * 0.05}>
                <div className="group grid gap-4 py-7 transition-colors duration-300 hover:bg-hair/40 md:grid-cols-[220px_1fr]">
                  <h3 className="text-[17px] font-normal transition-colors duration-300 group-hover:text-accent">
                    {t(`fieldNotes.${shape}.name`)}
                  </h3>
                  <p className="max-w-2xl text-[13.5px] leading-relaxed text-muted">
                    {t(`fieldNotes.${shape}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* why it matters */}
        <section id="why" className="border-t border-hair py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('why.title')}</h2>
              <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('why.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-10 md:grid-cols-3">
            {WHY.map((item, i) => (
              <Reveal key={item} delay={i * 0.1}>
                <div className="border-t border-hair pt-6">
                  <h3 className="text-[17px] font-normal">{t(`why.items.${item}.name`)}</h3>
                  <p className="mt-3 text-[13.5px] leading-relaxed text-muted">
                    {t(`why.items.${item}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        {/* contact */}
        <section id="contact" className="border-t border-hair py-24">
          <Reveal>
            <div className="grid gap-10 md:grid-cols-[1fr_auto] md:items-end">
              <div className="max-w-xl">
                <h2 className="text-[32px] font-light tracking-[-0.02em]">{t('contact.title')}</h2>
                <p className="mt-4 text-[15px] leading-relaxed text-muted">{t('contact.lead')}</p>
              </div>
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="inline-flex h-10 items-center rounded-md bg-accent-solid px-5 text-[13px] font-medium text-accent-on transition-all duration-200 hover:opacity-90 hover:translate-y-[-1px]"
              >
                {CONTACT_EMAIL}
              </a>
            </div>
          </Reveal>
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
