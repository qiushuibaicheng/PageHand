import {existsSync} from "node:fs";

// Resolving from this module also works with spaces, non-ASCII characters and arbitrary cwd.
const source = new URL("../skill/pagehand/assets/", import.meta.url);
const base = existsSync(source) ? source : new URL("../../assets/", import.meta.url);
export const assetURL = name => new URL(name, base);
