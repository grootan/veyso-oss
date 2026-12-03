/**
 * The Fontsource stylesheets are imported for their side effect — each one
 * registers an `@font-face`. They carry no exports and no types; this is what
 * lets `fonts.ts` typecheck outside a bundler's own ambient declarations.
 */
declare module "*.css";
