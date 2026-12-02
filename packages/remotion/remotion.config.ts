import { Config } from "@remotion/cli/config";

/**
 * Remotion Studio config. It mirrors the resolver override the render worker
 * applies so the studio and the production render bundle behave identically.
 */
Config.overrideWebpackConfig((config) => ({
  ...config,
  resolve: {
    ...config.resolve,
    extensionAlias: {
      ...config.resolve?.extensionAlias,
      ".js": [".ts", ".tsx", ".js"],
    },
  },
}));

Config.setVideoImageFormat("jpeg");
Config.setOverwriteOutput(true);
