import { getTranslations } from 'next-intl/server';
import { AdaptiveJunction } from './AdaptiveJunction';
import { ControllerCompare } from './ControllerCompare';
import { CountUp } from './CountUp';
import { HeroStreetSection } from './HeroStreet';
import { JunctionShapes } from './JunctionShapes';
import { LocaleMenu } from './LocaleMenu';
import { PixelSignal } from './PixelSignal';
import { Reveal } from './Reveal';
import { ThemeToggle } from './ThemeToggle';
import { Ticker } from './Ticker';

const CONTACT_EMAIL = 'hello@greenwave.example';

const NAV = ['numbers', 'adaptive', 'loop', 'compare', 'modes', 'contact'] as const;
const NUMBERS = ['crashes', 'redLight', 'delay'] as const;
const JOBS = ['count', 'decide', 'explain'] as const;
const GLANCE = ['junctions', 'modes', 'shapes'] as const;
const PROBLEM = ['wait', 'clock', 'clearance'] as const;
const LOOP_STEPS = ['count', 'share', 'gap', 'longest'] as const;
const LOOP_CARDS = ['c-mint', 'c-lav', 'c-pink', 'c-white'] as const;
const MODE_ROWS = ['fixed', 'adaptive', 'ai', 'manual'] as const;
const ENVELOPE = ['can', 'cannot', 'fails'] as const;
const SCOPE = ['layouts', 'lanes', 'sideBySide'] as const;

function Dots() {
  return (
    <span className="dots">
      <i />
      <i />
      <i />
    </span>
  );
}

function WinBar({ title }: { title: string }) {
  return (
    <div className="win-bar">
      <span>{title}</span>
      <Dots />
    </div>
  );
}

const richTags = {
  m: (chunks: React.ReactNode) => <span className="mint">{chunks}</span>,
  b: (chunks: React.ReactNode) => <b>{chunks}</b>,
  code: (chunks: React.ReactNode) => <code>{chunks}</code>,
};

/**
 * Public marketing page. It deliberately contains no link into the operator
 * console: the console is a separate URL handed out of band.
 *
 * The static sections render here on the server; the four live scenes are
 * client islands that read their own strings from the `marketing` namespace.
 */
export async function MarketingPage() {
  const t = await getTranslations('marketing');

  return (
    <>
      <header className="topbar">
        <div className="in">
          <a className="logo" href="#top">
            <Dots />
            {t('brand')}
          </a>
          <nav className="nav">
            {NAV.map((key) => (
              <a key={key} href={`#${key}`}>
                {t(`topbar.${key}`)}
              </a>
            ))}
          </nav>
          <div className="topbar-right">
            <LocaleMenu />
            <ThemeToggle />
            <a className="btn sm cta" href="#contact">
              {t('topbar.cta')}
            </a>
          </div>
        </div>
      </header>

      <main className="deck" id="top">
        {/* 01 opener */}
        <section className="slide light hero opener" aria-labelledby="opener-title">
          <div className="lane-lines" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </div>
          <div className="opener-grid">
            <div>
              <div className="eyebrow ruled">{t('opener.eyebrow')}</div>
              <h1 id="opener-title">
                {t('opener.title1')}
                <br />
                {t.rich('opener.title2', richTags)}
              </h1>
              <div className="bar" />
              <p className="lead">{t.rich('opener.lead', richTags)}</p>
              <div className="actions">
                <a className="btn solid" href="#contact">
                  {t('opener.ctaPrimary')}
                </a>
                <a className="btn" href="#adaptive">
                  {t('opener.ctaSecondary')}
                </a>
              </div>
              <div className="spec">{t('opener.spec')}</div>
            </div>
            <PixelSignal />
          </div>
          <div className="foot">
            <span>{t('opener.footLeft')}</span>
            <span>{t('opener.footRight')}</span>
          </div>
        </section>

        {/* 02 adaptive pitch */}
        <section className="slide light hero second" aria-labelledby="pitch-title">
          <div className="eyebrow">{t('pitch.eyebrow')}</div>
          <HeroStreetSection>
            <h2 className="display" id="pitch-title">
              {t('pitch.title1')}
              <br />
              {t.rich('pitch.title2', richTags)}
            </h2>
            <div className="bar" />
            <p className="lead">{t('pitch.lead')}</p>
          </HeroStreetSection>
          <div className="foot">
            <span>{t('pitch.footLeft')}</span>
            <span>{t('pitch.footRight')}</span>
          </div>
        </section>

        {/* 03 the numbers */}
        <Reveal>
          <section className="slide dark numbers" id="numbers" aria-labelledby="numbers-title">
            <Ticker />
            <div className="eyebrow ruled">{t('numbers.eyebrow')}</div>
            <h2 id="numbers-title">
              {t('numbers.title1')}
              <br />
              {t.rich('numbers.title2', richTags)}
            </h2>
            <p className="lede">{t('numbers.lede')}</p>
            <div className="stats">
              {NUMBERS.map((key) => (
                <div className="win" key={key}>
                  <WinBar title={t(`numbers.stats.${key}.bar`)} />
                  <div className="win-body">
                    <div className="n">
                      <CountUp value={Number(t(`numbers.stats.${key}.value`))} />
                      <b>{t(`numbers.stats.${key}.suffix`)}</b>
                    </div>
                    <span className="u">{t(`numbers.stats.${key}.unit`)}</span>
                    <p>{t(`numbers.stats.${key}.body`)}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="footnote">{t('numbers.footnote')}</p>
            <div className="foot">
              <span>{t('numbers.footLeft')}</span>
              <span>{t('numbers.footRight')}</span>
            </div>
          </section>
        </Reveal>

        {/* 04 pair: what it does / an empty lane on green */}
        <div className="pair">
          <Reveal>
            <section className="slide light" aria-labelledby="jobs-title">
              <div className="eyebrow">{t('jobs.eyebrow')}</div>
              <h2 id="jobs-title">{t('jobs.title')}</h2>
              <div className="brief-grid">
                <div className="numlist">
                  {JOBS.map((key, i) => (
                    <div className="row" key={key}>
                      <span className="numbox">{i + 1}</span>
                      <div>
                        <b>{t(`jobs.items.${key}.name`)}</b>
                        <span>{t(`jobs.items.${key}.body`)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="win paper">
                  <WinBar title={t('jobs.windowTitle')} />
                  <div className="win-body">
                    {GLANCE.map((key) => (
                      <div className="stat" key={key}>
                        <span className="v">{t(`jobs.glance.${key}.value`)}</span>
                        <span className="k">{t(`jobs.glance.${key}.label`)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              <div className="foot">
                <span>{t('jobs.footLeft')}</span>
                <span>{t('jobs.footRight')}</span>
              </div>
            </section>
          </Reveal>

          <Reveal>
            <section className="slide light" aria-labelledby="problem-title">
              <div className="eyebrow">{t('problem.eyebrow')}</div>
              <h2 id="problem-title">
                {t('problem.title1')}
                <br />
                {t('problem.title2')}
              </h2>
              <div className="twocol" style={{ gridTemplateColumns: '1fr' }}>
                <div className="side" style={{ marginTop: 6 }}>
                  {PROBLEM.map((key) => (
                    <div key={key}>
                      <h4>{t(`problem.items.${key}.name`)}</h4>
                      <p className={key === 'clearance' ? 'dim' : undefined}>
                        {t(`problem.items.${key}.body`)}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
              <div className="foot">
                <span>{t('problem.footLeft')}</span>
                <span>{t('problem.footRight')}</span>
              </div>
            </section>
          </Reveal>
        </div>

        {/* 05 flagship: adaptive AI mode */}
        <Reveal>
          <section className="slide dark" id="adaptive" aria-labelledby="adaptive-title">
            <div className="eyebrow">{t('adaptive.eyebrow')}</div>
            <h2 id="adaptive-title">{t.rich('adaptive.title', richTags)}</h2>
            <p className="flag-intro">{t('adaptive.intro')}</p>
            <AdaptiveJunction />
            <div className="foot">
              <span>{t('adaptive.footLeft')}</span>
              <span>{t('adaptive.footRight')}</span>
            </div>
          </section>
        </Reveal>

        {/* 06 how a green gets its length */}
        <Reveal>
          <section className="slide light" id="loop" aria-labelledby="loop-title">
            <div className="eyebrow">{t('loop.eyebrow')}</div>
            <h2 id="loop-title">{t('loop.title')}</h2>
            <div className="flow">
              {LOOP_STEPS.map((key, i) => (
                <div className="step" key={key}>
                  <div className="n">{i + 1}</div>
                  <div className={`card ${LOOP_CARDS[i]}`}>
                    <b>{t(`loop.items.${key}.name`)}</b>
                    <p>{t.rich(`loop.items.${key}.body`, richTags)}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="foot">
              <span>{t('loop.footLeft')}</span>
              <span>{t('loop.footRight')}</span>
            </div>
          </section>
        </Reveal>

        {/* 07 fixed vs adaptive */}
        <Reveal>
          <section className="slide light" id="compare" aria-labelledby="compare-title">
            <div className="eyebrow">{t('compare.eyebrow')}</div>
            <h2 id="compare-title">{t('compare.title')}</h2>
            <ControllerCompare />
          </section>
        </Reveal>

        {/* 08 pair, two rows */}
        <div className="pair" id="modes">
          <Reveal>
            <section className="slide light" aria-labelledby="modes-title">
              <div className="eyebrow">{t('modes.eyebrow')}</div>
              <h2 id="modes-title">{t('modes.title')}</h2>
              <table className="modes">
                <thead>
                  <tr>
                    <th>{t('modes.columns.mode')}</th>
                    <th>{t('modes.columns.who')}</th>
                    <th>{t('modes.columns.use')}</th>
                  </tr>
                </thead>
                <tbody>
                  {MODE_ROWS.map((key) => (
                    <tr key={key} className={key === 'adaptive' || key === 'ai' ? 'hl' : undefined}>
                      <td>{t(`modes.rows.${key}.name`)}</td>
                      <td>{t(`modes.rows.${key}.who`)}</td>
                      <td>{t(`modes.rows.${key}.use`)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="foot">
                <span>{t('modes.footLeft')}</span>
                <span>{t('modes.footRight')}</span>
              </div>
            </section>
          </Reveal>

          <Reveal>
            <section className="slide dark" aria-labelledby="reviewer-title">
              <div className="eyebrow">{t('reviewer.eyebrow')}</div>
              <h2 id="reviewer-title">{t('reviewer.title')}</h2>
              <div className="twocol">
                <div className="win paper on-dark">
                  <WinBar title={t('reviewer.windowTitle')} />
                  <div className="quote">
                    <div className="who">{t('reviewer.who')}</div>
                    {t('reviewer.quote')}
                    <div className="chips">
                      <span className="chip ok">{t('reviewer.chips.within')}</span>
                      <span className="chip">{t('reviewer.chips.applied')}</span>
                    </div>
                  </div>
                </div>
                <div className="side">
                  <h4>{t('reviewer.side.name')}</h4>
                  <p>{t('reviewer.side.body')}</p>
                  <p className="dim">{t('reviewer.side.note')}</p>
                </div>
              </div>
              <div className="foot">
                <span>{t('reviewer.footLeft')}</span>
                <span>{t('reviewer.footRight')}</span>
              </div>
            </section>
          </Reveal>

          <Reveal>
            <section className="slide dark" aria-labelledby="shapes-title">
              <div className="eyebrow">{t('shapes.eyebrow')}</div>
              <h2 id="shapes-title">{t('shapes.title')}</h2>
              <JunctionShapes />
              <div className="foot">
                <span>{t('shapes.footLeft')}</span>
                <span>{t('shapes.footRight')}</span>
              </div>
            </section>
          </Reveal>

          <Reveal>
            <section className="slide light" aria-labelledby="envelope-title">
              <div className="eyebrow">{t('envelope.eyebrow')}</div>
              <h2 id="envelope-title">{t('envelope.title')}</h2>
              <div className="twocol">
                <div className="win paper">
                  <WinBar title={t('envelope.windowTitle')} />
                  <div className="quote">
                    <div className="big-num">{t('envelope.range')}</div>
                    <div style={{ marginTop: 8 }}>{t('envelope.rangeBody')}</div>
                    <div style={{ fontSize: 10, marginTop: 14, color: 'var(--ink-2)' }}>
                      {t('envelope.rangeNote')}
                    </div>
                  </div>
                </div>
                <div className="checks">
                  {ENVELOPE.map((key) => (
                    <div className="it" key={key}>
                      <i className={key === 'can' ? 'y' : key === 'cannot' ? 'n' : undefined} />
                      <div>
                        <b>{t(`envelope.items.${key}.name`)}</b>
                        <span>{t(`envelope.items.${key}.body`)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="foot">
                <span>{t('envelope.footLeft')}</span>
                <span>{t('envelope.footRight')}</span>
              </div>
            </section>
          </Reveal>
        </div>

        {/* 09 closer */}
        <Reveal>
          <section className="slide dark" id="contact" aria-labelledby="contact-title">
            <div className="eyebrow">{t('contact.eyebrow')}</div>
            <h2
              id="contact-title"
              style={{ fontSize: 'clamp(44px,6vw,80px)', lineHeight: 1.02, marginTop: 14 }}
            >
              {t('contact.title1')}
              <br />
              {t.rich('contact.title2', richTags)}
            </h2>
            <div className="closer-grid">
              <div>
                <p>{t('contact.body')}</p>
                <div className="mail">
                  <a className="btn solid" href={`mailto:${CONTACT_EMAIL}`}>
                    {CONTACT_EMAIL}
                  </a>
                </div>
              </div>
              <div className="win scope">
                <WinBar title={t('contact.windowTitle')} />
                <ul>
                  {SCOPE.map((key) => (
                    <li key={key}>{t(`contact.scope.${key}`)}</li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="foot">
              <span>{t('contact.footLeft')}</span>
              <span>{t('contact.footRight')}</span>
            </div>
          </section>
        </Reveal>
      </main>

      <footer className="footer">
        <div className="row">
          <span className="logo">
            <Dots />
            {t('brand')}
          </span>
          <small>{t('footer.tagline')}</small>
        </div>
      </footer>
    </>
  );
}
