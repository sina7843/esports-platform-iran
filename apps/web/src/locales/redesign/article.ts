/** New copy for the redesigned `article` page (docs/redesign/03-specs/article.md § Copy, rows marked new). fa and en side by side. */
export const fa = {
  'ar.about': "در این خبر:",
} satisfies Record<string, string>;

export const en: Record<keyof typeof fa, string> = {
  'ar.about': "In this story:",
};
