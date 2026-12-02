/**
 * The bundled font library, as side effects.
 *
 * Importing a Fontsource stylesheet registers an `@font-face` whose `src` points
 * at a file the bundler emits beside the code — so the browser fetches the face
 * from wherever the app is served and never from a font CDN. That is the whole
 * point: the render container has no outbound network, and a face it cannot
 * fetch is a card drawn in the wrong letters.
 *
 * `latin-<weight>.css` rather than the package root, which pulls every subset
 * the family ships. The `@font-face` rules are a few bytes each and the woff2
 * files are fetched lazily, so a card that uses one family costs one download
 * however long this list gets.
 *
 * This file is imported only by bundled entry points — never from
 * `index.ts`, which the renderer and the worker load in Node where a CSS
 * import would throw. Generated from the installed packages; the weights are
 * the ones `bookendFonts` declares.
 */

// Inter
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/inter/latin-800.css";
import "@fontsource/inter/latin-400-italic.css";
import "@fontsource/inter/latin-700-italic.css";

// DM Sans
import "@fontsource/dm-sans/latin-400.css";
import "@fontsource/dm-sans/latin-500.css";
import "@fontsource/dm-sans/latin-700.css";
import "@fontsource/dm-sans/latin-800.css";
import "@fontsource/dm-sans/latin-400-italic.css";
import "@fontsource/dm-sans/latin-700-italic.css";

// Work Sans
import "@fontsource/work-sans/latin-400.css";
import "@fontsource/work-sans/latin-500.css";
import "@fontsource/work-sans/latin-700.css";
import "@fontsource/work-sans/latin-800.css";
import "@fontsource/work-sans/latin-400-italic.css";
import "@fontsource/work-sans/latin-700-italic.css";

// Space Grotesk
import "@fontsource/space-grotesk/latin-400.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-700.css";

// Archivo
import "@fontsource/archivo/latin-400.css";
import "@fontsource/archivo/latin-500.css";
import "@fontsource/archivo/latin-700.css";
import "@fontsource/archivo/latin-800.css";
import "@fontsource/archivo/latin-400-italic.css";
import "@fontsource/archivo/latin-700-italic.css";

// Manrope
import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/latin-500.css";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/manrope/latin-800.css";

// Figtree
import "@fontsource/figtree/latin-400.css";
import "@fontsource/figtree/latin-500.css";
import "@fontsource/figtree/latin-700.css";
import "@fontsource/figtree/latin-800.css";
import "@fontsource/figtree/latin-400-italic.css";
import "@fontsource/figtree/latin-700-italic.css";

// Outfit
import "@fontsource/outfit/latin-400.css";
import "@fontsource/outfit/latin-500.css";
import "@fontsource/outfit/latin-700.css";
import "@fontsource/outfit/latin-800.css";

// Source Serif 4
import "@fontsource/source-serif-4/latin-400.css";
import "@fontsource/source-serif-4/latin-500.css";
import "@fontsource/source-serif-4/latin-700.css";
import "@fontsource/source-serif-4/latin-800.css";
import "@fontsource/source-serif-4/latin-400-italic.css";
import "@fontsource/source-serif-4/latin-700-italic.css";

// Playfair Display
import "@fontsource/playfair-display/latin-400.css";
import "@fontsource/playfair-display/latin-500.css";
import "@fontsource/playfair-display/latin-700.css";
import "@fontsource/playfair-display/latin-800.css";
import "@fontsource/playfair-display/latin-400-italic.css";
import "@fontsource/playfair-display/latin-700-italic.css";

// Lora
import "@fontsource/lora/latin-400.css";
import "@fontsource/lora/latin-500.css";
import "@fontsource/lora/latin-700.css";
import "@fontsource/lora/latin-400-italic.css";
import "@fontsource/lora/latin-700-italic.css";

// Libre Baskerville
import "@fontsource/libre-baskerville/latin-400.css";
import "@fontsource/libre-baskerville/latin-500.css";
import "@fontsource/libre-baskerville/latin-700.css";
import "@fontsource/libre-baskerville/latin-400-italic.css";
import "@fontsource/libre-baskerville/latin-700-italic.css";

// Bitter
import "@fontsource/bitter/latin-400.css";
import "@fontsource/bitter/latin-500.css";
import "@fontsource/bitter/latin-700.css";
import "@fontsource/bitter/latin-800.css";
import "@fontsource/bitter/latin-400-italic.css";
import "@fontsource/bitter/latin-700-italic.css";

// Fraunces
import "@fontsource/fraunces/latin-400.css";
import "@fontsource/fraunces/latin-500.css";
import "@fontsource/fraunces/latin-700.css";
import "@fontsource/fraunces/latin-800.css";
import "@fontsource/fraunces/latin-400-italic.css";
import "@fontsource/fraunces/latin-700-italic.css";

// JetBrains Mono
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-700.css";
import "@fontsource/jetbrains-mono/latin-800.css";
import "@fontsource/jetbrains-mono/latin-400-italic.css";
import "@fontsource/jetbrains-mono/latin-700-italic.css";

// IBM Plex Mono
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-700.css";
import "@fontsource/ibm-plex-mono/latin-400-italic.css";
import "@fontsource/ibm-plex-mono/latin-700-italic.css";

// Space Mono
import "@fontsource/space-mono/latin-400.css";
import "@fontsource/space-mono/latin-700.css";
import "@fontsource/space-mono/latin-400-italic.css";
import "@fontsource/space-mono/latin-700-italic.css";

// Bebas Neue
import "@fontsource/bebas-neue/latin-400.css";

// Anton
import "@fontsource/anton/latin-400.css";

// Instrument Serif
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
