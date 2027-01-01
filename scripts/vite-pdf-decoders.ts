/** pdf.js loads its image decoders by their own file names, so these keep them. */
export const assetFileNames = ({ names }: { readonly names: readonly string[] }) =>
  names.some((name) => name.endsWith("_nowasm_fallback.js"))
    ? "assets/[name][extname]"
    : "assets/[name]-[hash][extname]";
