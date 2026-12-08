import { getTranslations } from 'next-intl/server';
import { AppearanceMenu } from './AppearanceMenu';
import { CountUp } from './CountUp';
import { LiveJunction } from './LiveJunction';
import { LocaleMenu } from './LocaleMenu';
import { Marquee } from './Marquee';
import { Reveal } from './Reveal';

const CONTACT_EMAIL = 'hello@greenwave.example';

const CYCLE_STEPS = ['green', 'yellow', 'allRed', 'decision'] as const;
const MODES = ['fixed', 'adaptive', 'ai', 'manual'] as const;
const SHAPES = ['cross', 'roundabout', 'y', 't', 'penta'] as const;
const WHY = ['wait', 'safety', 'control'] as const;

/**
 * Public marketing page. It deliberately contains no link into the operator
 * console: the console is a separate URL handed out of band.
 *
 * This surface uses the glass and glow language; the console keeps its flat,
 * dense, hairline reading.
 */
export async function MarketingPage() {
  const t = await getTranslations('marketing');
  const common = await getTranslations('common');

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-bg text-white">
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <div
          className="mkt-bg absolute inset-0 bg-cover bg-center"
          style={{ backgroundImage: "url('/marketing-bg.png')" }}
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/35 to-black/75" />
      </div>

      <header className="sticky top-0 z-20 border-b border-white/10 bg-black/30 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-8 px-6">
          <span className="text-[12px] font-semibold tracking-[0.22em]">{common('appName')}</span>
          <nav className="hidden gap-7 text-[13px] text-white/70 md:flex">
            {(
              [
                ['#cycle', t('cycle.title')],
                ['#modes', t('modes.title')],
                ['#field-notes', t('fieldNotes.title')],
                ['#why', t('why.title')],
                ['#contact', t('contact.title')],
              ] as const
            ).map(([href, label]) => (
              <a key={href} href={href} className="transition-colors duration-200 hover:text-white">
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

      <main className="relative z-10 mx-auto max-w-6xl px-6">
        <section className="grid items-center gap-12 py-24 md:grid-cols-[1fr_auto] md:py-32">
          <div>
            <Reveal from="none">
              <span className="mkt-pill inline-flex items-center gap-2 px-4 py-1.5 text-[11px] tracking-[0.16em] uppercase text-white/80">
                {t('eyebrow')}
              </span>
            </Reveal>
            <Reveal delay={0.08}>
              <h1 className="mkt-glow mt-7 text-[clamp(3rem,8.5vw,6.75rem)] font-semibold leading-[0.98] tracking-[-0.03em]">
                {t('headlineLine1')}
                <br />
                <span className="bg-gradient-to-r from-[#c084fc] via-[#a855f7] to-[#60a5fa] bg-clip-text text-transparent">
                  {t('headlineLine2')}
                </span>
              </h1>
            </Reveal>
            <Reveal delay={0.16}>
              <p className="mt-7 max-w-xl text-[16px] leading-relaxed text-white/75">{t('body')}</p>
            </Reveal>
            <Reveal delay={0.24}>
              <div className="mt-10 flex flex-wrap items-center gap-4">
                <a
                  href="#contact"
                  className="inline-flex h-12 items-center rounded-xl bg-gradient-to-r from-[#8A2BE2] to-[#9370DB] px-7 text-[14px] font-medium text-white shadow-[0_8px_30px_rgba(138,43,226,0.45)] transition-all duration-200 hover:translate-y-[-2px] hover:shadow-[0_12px_40px_rgba(138,43,226,0.6)]"
                >
                  {t('ctaPrimary')}
                </a>
                <a
                  href="#cycle"
                  className="mkt-pill inline-flex h-12 items-center px-7 text-[14px] text-white/90"
                >
                  {t('ctaSecondary')}
                </a>
              </div>
            </Reveal>
          </div>

          <Reveal delay={0.2} from="right" className="hidden md:block">
            <div className="mkt-glass w-[320px] p-7">
              <LiveJunction />
            </div>
          </Reveal>
        </section>

        <section className="grid gap-6 py-10 md:grid-cols-3">
          {(['junctions', 'modes', 'shapes'] as const).map((key, i) => (
            <Reveal key={key} delay={i * 0.08}>
              <div className="mkt-glass p-8">
                <div className="mkt-glow text-[52px] font-semibold leading-none tracking-[-0.03em]">
                  <CountUp value={Number(t(`stats.${key}.value`))} />
                </div>
                <div className="mt-3 text-[13.5px] text-white/70">{t(`stats.${key}.label`)}</div>
              </div>
            </Reveal>
          ))}
        </section>

        <section className="py-10">
          <Marquee className="text-white/60" duration={46}>
            {SHAPES.map((shape) => (
              <span key={shape} className="flex shrink-0 items-center gap-12">
                <span className="text-[13px] tracking-[0.2em] uppercase">
                  {t(`fieldNotes.${shape}.name`)}
                </span>
                <span className="h-1.5 w-1.5 rounded-full bg-[#a855f7]" />
              </span>
            ))}
          </Marquee>
        </section>

        <section id="cycle" className="py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="mkt-glow text-[36px] font-semibold tracking-[-0.02em]">
                {t('cycle.title')}
              </h2>
              <p className="mt-4 text-[16px] leading-relaxed text-white/70">{t('cycle.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
            {CYCLE_STEPS.map((step, i) => (
              <Reveal key={step} delay={i * 0.1}>
                <div className="mkt-glass h-full p-7">
                  <span className="text-[11px] tracking-[0.2em] text-[#c084fc]">0{i + 1}</span>
                  <h3 className="mt-5 text-[19px] font-medium">{t(`cycle.steps.${step}.name`)}</h3>
                  <p className="mt-3 text-[14px] leading-relaxed text-white/70">
                    {t(`cycle.steps.${step}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        <section id="modes" className="py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="mkt-glow text-[36px] font-semibold tracking-[-0.02em]">
                {t('modes.title')}
              </h2>
              <p className="mt-4 text-[16px] leading-relaxed text-white/70">{t('modes.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-6 md:grid-cols-2 lg:grid-cols-4">
            {MODES.map((mode, i) => (
              <Reveal key={mode} delay={i * 0.08}>
                <div className="mkt-glass h-full p-7">
                  <h3 className="text-[19px] font-medium text-[#c084fc]">
                    {t(`modes.${mode}.name`)}
                  </h3>
                  <p className="mt-3 text-[14px] leading-relaxed text-white/70">
                    {t(`modes.${mode}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        <section id="field-notes" className="py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="mkt-glow text-[36px] font-semibold tracking-[-0.02em]">
                {t('fieldNotes.title')}
              </h2>
              <p className="mt-4 text-[16px] leading-relaxed text-white/70">
                {t('fieldNotes.lead')}
              </p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-6 md:grid-cols-2">
            {SHAPES.map((shape, i) => (
              <Reveal key={shape} delay={i * 0.06}>
                <div className="mkt-glass p-7">
                  <h3 className="text-[18px] font-medium">{t(`fieldNotes.${shape}.name`)}</h3>
                  <p className="mt-3 text-[14px] leading-relaxed text-white/70">
                    {t(`fieldNotes.${shape}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        <section id="why" className="py-24">
          <Reveal>
            <div className="max-w-xl">
              <h2 className="mkt-glow text-[36px] font-semibold tracking-[-0.02em]">
                {t('why.title')}
              </h2>
              <p className="mt-4 text-[16px] leading-relaxed text-white/70">{t('why.lead')}</p>
            </div>
          </Reveal>
          <div className="mt-14 grid gap-6 md:grid-cols-3">
            {WHY.map((item, i) => (
              <Reveal key={item} delay={i * 0.1}>
                <div className="mkt-glass h-full p-7">
                  <h3 className="text-[18px] font-medium">{t(`why.items.${item}.name`)}</h3>
                  <p className="mt-3 text-[14px] leading-relaxed text-white/70">
                    {t(`why.items.${item}.body`)}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </section>

        <section id="contact" className="py-24">
          <Reveal>
            <div className="mkt-glass grid gap-8 p-10 md:grid-cols-[1fr_auto] md:items-center">
              <div className="max-w-xl">
                <h2 className="mkt-glow text-[32px] font-semibold tracking-[-0.02em]">
                  {t('contact.title')}
                </h2>
                <p className="mt-4 text-[15px] leading-relaxed text-white/70">
                  {t('contact.lead')}
                </p>
              </div>
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="inline-flex h-12 items-center rounded-xl bg-gradient-to-r from-[#8A2BE2] to-[#9370DB] px-7 text-[14px] font-medium text-white shadow-[0_8px_30px_rgba(138,43,226,0.45)] transition-all duration-200 hover:translate-y-[-2px]"
              >
                {CONTACT_EMAIL}
              </a>
            </div>
          </Reveal>
        </section>
      </main>

      <footer className="relative z-10 border-t border-white/10">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-6 py-10 text-[12px] text-white/50 md:flex-row md:items-center md:justify-between">
          <span>
            {common('appName')} — {t('footer.tagline')}
          </span>
          <span>{t('footer.rights')}</span>
        </div>
      </footer>
    </div>
  );
}
