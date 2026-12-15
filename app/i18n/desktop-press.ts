const copy = [
  ["Facts, descriptions, screenshots, and brand assets.", "Fiches techniques, descriptions, captures d’écran et éléments visuels.", "Informações, descrições, capturas de tela e materiais da marca."],
  ["Download complete kit (English)", "Télécharger le dossier complet (anglais)", "Baixar kit completo (inglês)"],
  ["The ZIP includes English text and original media files.", "Le ZIP contient les textes en anglais et les fichiers médias originaux.", "O ZIP inclui textos em inglês e arquivos de mídia originais."],
  ["Complete kit", "Dossier complet", "Kit completo"],
  ["Factsheet", "Fiche technique", "Ficha técnica"],
  ["About the game.", "À propos du jeu.", "Sobre o jogo."],
  ["Please preserve logo proportions and colors.", "Veuillez conserver les proportions et les couleurs des logos.", "Preserve as proporções e cores dos logos."],
  ["PNG logo", "Logo PNG", "Logo PNG"],
  ["Visit game website", "Visiter le site du jeu", "Visitar o site do jogo"],
  ["Released December 3, 2026", "Sorti le 3 décembre 2026", "Lançado em 3 de dezembro de 2026"],
  ["Released December 14, 2026", "Sorti le 14 décembre 2026", "Lançado em 14 de dezembro de 2026"],
  ["Psychological horror", "Horreur psychologique", "Terror psicológico"],
] as const;

export const desktopPressFrench = Object.fromEntries(copy.map(([source, fr]) => [source, fr]));
export const desktopPressPortuguese = Object.fromEntries(copy.map(([source, , pt]) => [source, pt]));
