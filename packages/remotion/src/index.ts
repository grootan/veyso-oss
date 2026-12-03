export { RenderingProvider, useIsRendering } from "./components/Fonts.js";
export { VeysoComposition, calculateVeysoMetadata, type VeysoCompositionProps } from "./VeysoComposition.js";
export { RemotionRoot } from "./Root.js";
export { AssetBaseContext, AssetUrlsContext, useAssetUrl } from "./assets.js";
export { AnimatedCursor } from "./components/AnimatedCursor.js";
export {
  MediaComponentsProvider,
  useMediaComponents,
  useVideoComponent,
  useAudioComponent,
  type MediaComponents,
  type VideoComponent,
  type AudioComponent,
} from "./components/VideoLayer.js";
export { BackgroundLayer, MeshLayer, PatternLayer } from "./components/Background.js";
export { AudioTracks, audioTrackFrames } from "./components/AudioTracks.js";
export { CaptionLayer } from "./components/Captions.js";
export { FontGate, ProjectFontFaces, loadFontSpecs, timelineFontSpecs, type FontSetLike } from "./components/Fonts.js";
export {
  FocusOverlay,
  activeFocus,
  activeFocusEffects,
  blurRadius,
  focusTransform,
  overlayIsVisible,
  blurRegionStyle,
  dimClipPath,
} from "./components/Focus.js";
export {
  TransitionWrapper,
  enterStyles,
  exitStyles,
  mergeTransitionStyles,
  type TransitionStyles,
} from "./components/Transitions.js";
export { BodySection, cardBox, videoClips } from "./sections/Body.js";
export { BookendSection, cardEntrance, cardLineStyle, elementMotion } from "./sections/Bookend.js";

/**
 * The composition id the renderer selects. Remotion only permits letters,
 * digits and hyphens in an id, so it is spelled with a hyphen.
 */
export const VEYSO_COMPOSITION_ID = "VEYSO";

/**
 * The launch film, which shares no machinery with the project composition —
 * it draws a brief rather than a timeline.
 */
export {
  LaunchComposition,
  calculateLaunchMetadata,
  sampleLaunchBrief,
  type LaunchCompositionProps,
} from "./launch/LaunchComposition.js";
export { launchThemes, fade, type LaunchTheme } from "./launch/theme.js";
export const LAUNCH_COMPOSITION_ID = "LAUNCH";
export {
  GeneratedComposition,
  calculateGeneratedMetadata,
  type GeneratedCompositionProps,
} from "./generated/GeneratedComposition.js";
export const GENERATED_COMPOSITION_ID = "GENERATED";
