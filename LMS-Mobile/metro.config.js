const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);

// The app bundles only its own folder. Imports from LMS-Frontend are type-only (erased by Babel), so Metro never
// needs the web folder; app-bundles-alone.test.ts fails if a runtime import from it comes back.

module.exports = withNativeWind(config, { input: './src/global.css' });
