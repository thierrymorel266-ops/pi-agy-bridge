import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

function tryExecTrim(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function findPiRoot() {
  const whichPi = tryExecTrim("which", ["pi"]);
  if (whichPi) {
    try {
      let cur = dirname(realpathSync(whichPi));
      for (let i = 0; i < 6; i++) {
        if (existsSync(join(cur, "dist", "index.js"))) return cur;
        cur = dirname(cur);
      }
    } catch {
      // ignore
    }
  }
  const globalRoot = tryExecTrim("npm", ["root", "-g"]);
  const candidates = [
    globalRoot ? join(globalRoot, "@earendil-works", "pi-coding-agent") : "",
    join(homedir(), ".local", "lib", "node_modules", "@earendil-works", "pi-coding-agent"),
  ].filter(Boolean);
  for (const cand of candidates) {
    if (existsSync(join(cand, "dist", "index.js"))) return cand;
  }
  return null;
}

const piRoot = findPiRoot();
if (piRoot) {
  const map = new Map([
    ["@earendil-works/pi-coding-agent", join(piRoot, "dist", "index.js")],
    ["@earendil-works/pi-ai", join(piRoot, "node_modules", "@earendil-works", "pi-ai", "dist", "index.js")],
    ["@earendil-works/pi-tui", join(piRoot, "node_modules", "@earendil-works", "pi-tui", "dist", "index.js")],
    ["typebox", join(piRoot, "node_modules", "typebox", "build", "index.mjs")],
  ]);
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const hit = map.get(specifier);
      if (hit && existsSync(hit)) {
        return { url: pathToFileURL(hit).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}
