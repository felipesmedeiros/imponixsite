import type { Metadata } from "next";
import { DesktopPressKit } from "../../../components/DesktopPressKit";
import { createPageMetadata } from "../../../lib/seo";
import kit from "../../../../content/photoncytosis/press-kit.json";

export const metadata: Metadata = createPageMetadata({
  path: "/games/photoncytosis/press-kit",
  title: "Photoncytosis Press Kit | Imponix Game Studio",
  description: "Official Photoncytosis press kit with facts, descriptions, original screenshots, logos, and key art for the desktop life simulation available on Steam for Windows.",
  image: kit.keyArt.src,
  imageAlt: kit.keyArt.alt,
});

export default function PhotoncytosisPressKitPage() {
  return <DesktopPressKit kit={kit} />;
}
