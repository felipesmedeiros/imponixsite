import type { Metadata } from "next";
import Image from "next/image";
import muchiPressKit from "../content/muchi/press-kit.json";
import noemaStores from "../content/noema/stores.json";
import photonPressKit from "../content/photoncytosis/press-kit.json";
import { ExternalLinkIcon } from "./components/ExternalLinkIcon";
import { JsonLd } from "./components/JsonLd";
import { T } from "./components/LanguageProvider";
import { SiteFooter } from "./components/SiteFooter";
import { SiteHeader } from "./components/SiteHeader";
import { SocialFeedSection } from "./components/SocialFeedSection";
import { createPageMetadata, organizationJsonLd, websiteJsonLd } from "./lib/seo";

export const metadata: Metadata = createPageMetadata({
  path: "/",
  title: "Imponix Game Studio | Independent Games & Desktop Companions",
  description:
    "Discover Game Store Chronicle, NOEMA, Veil of Shadows, Photoncytosis, and Muchi from Imponix Game Studio. Play Muchi free on Steam and find NOEMA on Steam and Xbox.",
});

export default function Home() {
  return (
    <div className="site-shell home-shell">
      <JsonLd data={organizationJsonLd} />
      <JsonLd data={websiteJsonLd} />
      <SiteHeader />

      <main>
        <section className="home-hero" aria-labelledby="home-title">
          <div className="home-hero__grid" aria-hidden="true" />
          <div className="home-hero__copy page-width">
            <p className="eyebrow eyebrow--blue"><T>Independent games · Montréal + Fortaleza</T></p>
            <h1 id="home-title">
              <T>Two friends.</T>
              <span><T>Worlds worth remembering.</T></span>
            </h1>
            <p className="home-hero__lede">
              <T>We are Imponix, a two-person game studio creating characterful worlds inspired by the games, stories, and eras we love.</T>
            </p>
            <div className="button-row">
              <a className="button button--light" href="#games">
                <T>Explore our games</T>
              </a>
              <a className="text-link" href="/studio">
                <T>Meet the studio</T> <ExternalLinkIcon />
              </a>
            </div>
          </div>

          <div className="home-hero__signal" aria-hidden="true">
            <span>IMX</span>
            <i />
            <small><T>02 people / 05 worlds</T></small>
          </div>
        </section>

        <section className="games-index page-width" id="games" aria-labelledby="games-title">
          <div className="section-heading section-heading--split">
            <div>
              <p className="eyebrow"><T>Our games</T></p>
              <h2 id="games-title"><T>Pick a world.</T></h2>
            </div>
            <p>
              <T>Different genres, one shared obsession: making games with a strong point of view.</T>
            </p>
          </div>

          <article className="game-portal game-portal--gsc">
            <div className="game-portal__copy">
              <p className="game-portal__number"><T>01 / Simulation</T></p>
              <Image
                className="gsc-official-logo gsc-official-logo--portal"
                src="/games/gsc/logo.png"
                alt="Game Store Chronicle"
                width={1280}
                height={720}
              />
              <p className="game-portal__tagline"><T>It is not just a simulator. It is playable history.</T></p>
              <p className="game-portal__description">
                <T>Read the market, stock the right products, set your prices, and grow a small game shop through the changing eras of gaming.</T>
              </p>
              <div className="button-row">
                <a className="button button--ink" href="/games/game-store-chronicle">
                  <T>Enter the store</T>
                </a>
                <a
                  className="text-link text-link--ink"
                  href="https://store.steampowered.com/app/3463400/Game_Store_Chronicle/"
                  target="_blank"
                  rel="noreferrer"
                >
                  <T>Buy on Steam</T> <ExternalLinkIcon />
                </a>
                <a
                  className="text-link text-link--ink"
                  data-track-event="mod_tool_download"
                  href="https://downloads.imponix.com/GSC%20Mod%20Studio%20Setup%200.3.0.zip"
                  target="_blank"
                  rel="noreferrer"
                  title="Download GSC Mod Studio 0.3.0"
                >
                  <T>Mod Studio</T> <ExternalLinkIcon />
                </a>
              </div>
            </div>

            <div className="gsc-portal-art gsc-portal-art--official">
              <Image
                src="/games/gsc/feature.jpg"
                alt="An Ultravision console, joystick, cartridges, and boxed stock from Game Store Chronicle"
                fill
                sizes="(max-width: 1000px) 100vw, 55vw"
              />
            </div>
          </article>

          <article className="game-portal game-portal--noema">
            <div className="game-portal__copy">
              <p className="game-portal__number"><T>02 / Psychological horror · Available now</T></p>
              <Image
                className="noema-title-lockup noema-title-lockup--portal"
                src="/games/noema/library-logo.png"
                alt="NOEMA"
                width={800}
                height={720}
              />
              <p className="game-portal__tagline"><T>Routine becomes ritual. Pay attention.</T></p>
              <p className="game-portal__description">
                <T>NOEMA is a quiet psychological horror experience set entirely inside an unfamiliar computer terminal.</T>
              </p>
              <div className="button-row">
                <a
                  className="button noema-button"
                  href={noemaStores.steam}
                  target="_blank"
                  rel="noreferrer"
                  data-track-label="Buy NOEMA on Steam"
                >
                  <T>Buy on Steam</T> <ExternalLinkIcon />
                </a>
                <a className="text-link noema-text-link" href={noemaStores.xbox} target="_blank" rel="noreferrer" data-track-label="Buy NOEMA on Xbox">
                  <T>Buy on Xbox</T> <ExternalLinkIcon />
                </a>
                <a className="text-link noema-text-link" href="/games/noema">
                  <T>Explore NOEMA</T> <span aria-hidden="true">→</span>
                </a>
              </div>
            </div>

            <div className="noema-portal-art">
              <Image
                src="/games/noema/screenshot-terminal.png"
                alt="The NOEMA terminal displaying a signal-processing assignment"
                fill
                sizes="(max-width: 1000px) 100vw, 55vw"
              />
            </div>
          </article>

          <article className="game-portal game-portal--vos">
            <div className="game-portal__copy">
              <p className="game-portal__number"><T>03 / Action adventure</T></p>
              <Image
                className="vos-official-logo vos-official-logo--portal"
                src="/games/vos/logo.png"
                alt="Veil of Shadows"
                width={1338}
                height={1000}
              />
              <p className="game-portal__tagline"><T>Some memories refuse to stay buried.</T></p>
              <p className="game-portal__description">
                <T>Guide Sirene through a fractured forest, recover what she has forgotten, and survive the shadows closing in around her.</T>
              </p>
              <div className="button-row">
                <a className="button button--bone" href="/games/veil-of-shadows">
                  <T>Enter the forest</T>
                </a>
                <a
                  className="text-link text-link--bone"
                  href="https://store.steampowered.com/app/2613120/Veil_of_Shadows/"
                  target="_blank"
                  rel="noreferrer"
                >
                  <T>Buy on Steam</T> <ExternalLinkIcon />
                </a>
              </div>
            </div>

            <div className="vos-portal-art vos-portal-art--official">
              <Image
                src="/games/vos/hero.jpg"
                alt="Sirene drawing her bow in the forest, with her cat nearby"
                fill
                sizes="(max-width: 1000px) 100vw, 55vw"
              />
            </div>
          </article>

          <article className="game-portal game-portal--photon">
            <div className="game-portal__copy">
              <p className="game-portal__number"><T>04 / Desktop life simulation · Available now</T></p>
              <Image
                className="photon-logo photon-logo--portal"
                src="/games/photoncytosis/logo-retrotronic.svg"
                alt="Photoncytosis"
                width={740}
                height={236}
                unoptimized
              />
              <p className="game-portal__tagline"><T>A little life, living in the light of your screen.</T></p>
              <p className="game-portal__description"><T>Watch a tiny organism feed on desktop light, grow specialized cells, and make your everyday screen its habitat.</T></p>
              <div className="button-row">
                <a className="button photon-button" href={photonPressKit.steam} target="_blank" rel="noreferrer" data-track-label="Buy Photoncytosis on Steam" data-track-placement="home_photon_card"><T>Buy on Steam</T> <ExternalLinkIcon /></a>
                <a className="text-link photon-text-link" href="/games/photoncytosis"><T>Meet the organism</T> <span aria-hidden="true">→</span></a>
              </div>
            </div>
            <div className="photon-portal-art">
              <Image src="/games/photoncytosis/hero.png" alt="A branching pixel organism feeding on light from a desktop window" fill sizes="(max-width: 1000px) 100vw, 55vw" unoptimized />
            </div>
          </article>
          <article className="game-portal game-portal--muchi">
            <div className="game-portal__copy">
              <p className="game-portal__number"><T>05 / Cozy desktop pet · Free to play</T></p>
              <Image className="muchi-logo" src="/games/muchi/logo.png" alt="Muchi" width={1280} height={560} unoptimized />
              <p className="game-portal__tagline"><T>A little company for your day.</T></p>
              <p className="game-portal__description"><T>Share snacks, play little games, and grow flowers with a cozy desktop companion.</T></p>
              <div className="button-row">
                <a className="button muchi-button" href={muchiPressKit.steam} target="_blank" rel="noreferrer" data-track-label="Play Muchi free on Steam" data-track-placement="home_muchi_card"><T>Play free on Steam</T> <ExternalLinkIcon /></a>
                <a className="text-link muchi-text-link" href="/games/muchi"><T>Meet Muchi</T> <span aria-hidden="true">→</span></a>
              </div>
            </div>
            <div className="muchi-portal-art"><Image src="/games/muchi/hero.png" alt="Official Muchi artwork showing the cheerful desktop pet peeking over a window in warm sunlight" fill sizes="(max-width: 1000px) 100vw, 55vw" unoptimized /></div>
          </article>
        </section>

        <SocialFeedSection />

        <section className="studio-note">
          <div className="page-width studio-note__inner">
            <div className="studio-note__mark" aria-hidden="true">2</div>
            <div>
              <p className="eyebrow eyebrow--blue"><T>Small by design</T></p>
              <h2><T>Two friends, making the games we want to play.</T></h2>
            </div>
            <a className="button button--outline" href="/studio">
              <T>About Imponix</T>
            </a>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
