import { registerRoot } from "remotion";
import "./fonts.js";
import { RemotionRoot } from "./Root.js";

// Bundle entry point used by Remotion Studio and by the render worker.
registerRoot(RemotionRoot);
