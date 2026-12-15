import type { Metadata } from "next";
import { DesktopPressKit } from "../../../components/DesktopPressKit";
import { createPageMetadata } from "../../../lib/seo";
import kit from "../../../../content/muchi/press-kit.json";

export const metadata: Metadata = createPageMetadata({
  path: "/games/muchi/press-kit",
  title: "Muchi Press Kit | Imponix Game Studio",
  description: "Official Muchi press kit with facts, descriptions, original screenshots, logos, and key art for the free-to-play desktop pet available on Steam for Windows.",
  image: kit.keyArt.src,
  imageAlt: kit.keyArt.alt,
});

export default function MuchiPressKitPage() {
  return <DesktopPressKit kit={kit} />;
}
